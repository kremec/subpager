import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Firestore } from "firebase-admin/firestore";

import { createErrorReporter, errorMessage } from "@/log";
import { SPIN_MATCHING_HORIZON } from "@/pager/event-job";
import { schedule } from "@/schedule";
import { fetchIncidentIds, fetchReport } from "@/spin/client";
import { syncSpinReport } from "@/spin/publish";
import { readCache, writeJson } from "@/storage";
import {
  cachedReport,
  spinReport,
  storedNotice,
  type CachedReport,
  type CatalogEntry,
  type SpinCatalog,
  type SpinReport,
} from "@/types/spin/catalog";

const pollInterval = 3_600_000;
const retryDelay = 300_000;
const briefRetries = 2;

interface PendingRead {
  due: number;
  attempts: number;
  expiresAt: number;
}

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export class SpinSync implements SpinCatalog {
  reports: CatalogEntry[] = [];
  revision = "";

  private cached = new Map<string, CachedReport>();
  private pending = new Map<string, PendingRead>();
  private pollAt = 0;
  private pausedUntil = 0;
  private changed = true;
  private onChange?: () => void;
  private abort = new AbortController();
  private reportError = createErrorReporter("SPIN sync");
  private timer = schedule(
    () => {
      const due = [...this.pending.values()].map((read) => read.due);
      return { at: Math.max(this.pausedUntil, Math.min(this.pollAt, ...due)) };
    },
    () => this.run(),
  );

  constructor(
    private db: Firestore,
    private url: string,
    private cachePath: string,
  ) {
    for (const report of readCache(cachePath, cachedReport))
      this.cached.set(report.id, report);
    for (const { id, expiresAt } of readCache(this.queuePath, storedNotice))
      this.pending.set(id, { due: 0, attempts: briefRetries, expiresAt });
  }

  private get queuePath() {
    return `${this.cachePath}.pending`;
  }

  start(onChange: () => void) {
    this.onChange = onChange;
    this.timer.wake();
  }

  // Refresh everything, including notices missed while disconnected.
  recover() {
    this.pollAt = 0;
    this.timer.wake();
  }

  notify(id: string) {
    const now = Date.now();
    // Group repeated notices for the same incident.
    this.pending.set(id, {
      due: now + 1000,
      attempts: 0,
      expiresAt: now + SPIN_MATCHING_HORIZON,
    });
    this.timer.wake();
  }

  async stop() {
    this.abort.abort();
    await this.timer.stop();
    this.save();
  }

  private save() {
    writeJson(this.cachePath, [...this.cached.values()]);
    writeJson(
      this.queuePath,
      [...this.pending].map(([id, { expiresAt }]) => ({ id, expiresAt })),
    );
  }

  private async run() {
    try {
      this.save();
      const feedError = await this.poll();
      const detailError = await this.readPending();
      this.save();
      if (this.changed) await this.publish();
      const failure = detailError ?? feedError;
      this.reportError(failure ? errorMessage(failure) : null);
    } catch (error) {
      if (this.abort.signal.aborted) return;
      this.reportError(errorMessage(error));
      this.pollAt = 0;
      this.pausedUntil = Date.now() + retryDelay;
    }
  }

  private async poll() {
    const now = Date.now();
    if (this.pollAt > now) return;
    this.pollAt = now + pollInterval;
    // Compare with peers even if SPIN has no updates.
    this.changed = true;

    let ids = new Set<string>();
    let failure: unknown;
    try {
      ids = await fetchIncidentIds(this.url, this.abort.signal);
    } catch (error) {
      failure = error;
      this.pollAt = now + retryDelay;
    }
    for (const id of [...ids, ...this.cached.keys()]) {
      if (!this.pending.has(id))
        this.pending.set(id, {
          due: now,
          attempts: briefRetries,
          expiresAt: now + pollInterval,
        });
    }
    return failure;
  }

  // The newest read goes first, so live notices don't wait for a full refresh.
  private nextRead() {
    const now = Date.now();
    return [...this.pending]
      .filter(([, { due }]) => due <= now)
      .sort(([, a], [, b]) => b.due - a.due)[0];
  }

  private async readPending() {
    let failure: unknown;
    for (let next; (next = this.nextRead());) {
      const [id, read] = next;
      let done = read.attempts >= briefRetries;
      try {
        const report = await fetchReport(id, this.abort.signal);
        if (report) {
          this.update(report);
          done = true;
        }
      } catch (error) {
        this.abort.signal.throwIfAborted();
        failure = error;
        done = false;
      }
      // Keep a newer notice that arrived during the request.
      if (this.pending.get(id) !== read) continue;
      const now = Date.now();
      if (done || read.expiresAt <= now) this.pending.delete(id);
      else
        read.due = now + (read.attempts++ < briefRetries ? 5000 : retryDelay);
    }
    return failure;
  }

  private update(report: SpinReport) {
    const previous = this.cached.get(report.id);
    this.cached.set(report.id, { ...report, observedAt: Date.now() });
    if (!previous || !isDeepStrictEqual(spinReport.parse(previous), report))
      this.changed = true;
  }

  private async publish() {
    const cutoff = new Date(Date.now() - SPIN_MATCHING_HORIZON).toISOString();
    for (const [id, { eventAt }] of this.cached)
      if (eventAt < cutoff) this.cached.delete(id);

    const published = await this.db
      .collection("spinEvents")
      .where("eventAt", ">=", cutoff)
      .get();
    for (const doc of published.docs) {
      const local = this.cached.get(doc.id);
      if (local)
        this.cached.set(
          doc.id,
          await syncSpinReport(doc, local, this.revision),
        );
    }

    const events = [...this.cached.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((report) => spinReport.parse(report));
    this.reports = events.map((event) => ({ event, hash: hash(event) }));
    this.revision = hash(events);
    this.changed = false;
    this.onChange?.();
  }
}
