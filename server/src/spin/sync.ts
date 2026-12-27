import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Firestore } from "firebase-admin/firestore";

import { SPIN_MATCHING_HORIZON } from "@/pager/event-job";
import { schedule } from "@/schedule";
import { fetchIncidentIds, fetchReport } from "@/spin/client";
import { watchSpin } from "@/spin/live";
import { syncSpinReport } from "@/spin/publish";
import { readCache, writeJson } from "@/storage";
import {
  cachedReport,
  spinReport,
  storedNotice,
  type CachedReport,
  type CatalogEntry,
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

export function createSpinSync(db: Firestore, url: string, cachePath: string) {
  const catalog = { reports: [] as CatalogEntry[], revision: "" };
  const cached = new Map<string, CachedReport>();
  const pending = new Map<string, PendingRead>();
  const queuePath = `${cachePath}.pending`;
  for (const report of readCache(cachePath, cachedReport))
    cached.set(report.id, report);
  for (const { id, expiresAt } of readCache(queuePath, storedNotice))
    pending.set(id, { due: 0, attempts: 0, expiresAt });

  const abort = new AbortController();
  let pollAt = 0;
  let changed = true;

  function next() {
    // Retry a failed publication.
    if (changed) return { at: 0 };
    const due = [...pending.values()].map((read) => read.due);
    return { at: Math.min(pollAt, ...due) };
  }

  function start(group: number, onChange: () => void) {
    const timer = schedule("SPIN sync", next, () => run(onChange));
    timer.wake();

    function recover() {
      pollAt = 0;
      timer.wake();
    }

    function notify(id: string) {
      const now = Date.now();
      // Group repeated notices for the same incident.
      pending.set(id, {
        due: now + 1000,
        attempts: 0,
        expiresAt: now + SPIN_MATCHING_HORIZON,
      });
      timer.wake();
    }

    const disconnect = group
      ? watchSpin(group, { recover, notify })
      : undefined;
    return async () => {
      disconnect?.();
      abort.abort();
      await timer.stop();
      save();
    };
  }

  function save() {
    writeJson(cachePath, [...cached.values()]);
    writeJson(
      queuePath,
      [...pending].map(([id, { expiresAt }]) => ({ id, expiresAt })),
    );
  }

  async function poll() {
    const now = Date.now();
    if (pollAt > now) return;
    pollAt = now + pollInterval;
    // Compare with peers even if SPIN has no updates.
    changed = true;

    let ids = new Set<string>();
    let failure: unknown;
    try {
      ids = await fetchIncidentIds(url, abort.signal);
    } catch (error) {
      failure = error;
      pollAt = now + retryDelay;
    }
    for (const id of [...ids, ...cached.keys()]) {
      if (!pending.has(id))
        pending.set(id, {
          due: now,
          attempts: briefRetries,
          expiresAt: now + pollInterval,
        });
    }
    return failure;
  }

  // The newest read goes first, so live notices don't wait for a full refresh.
  function nextRead(failed: ReadonlySet<PendingRead>) {
    const now = Date.now();
    return [...pending]
      .filter(([, read]) => read.due <= now && !failed.has(read))
      .sort(([, a], [, b]) => b.due - a.due)[0];
  }

  async function run(onChange: () => void) {
    save();
    let failure = await poll();

    // Leave failed reads for a later run, so an outage can't hold up matching.
    const failed = new Set<PendingRead>();
    for (let entry; (entry = nextRead(failed));) {
      const [id, read] = entry;
      let done = false;
      try {
        const report = await fetchReport(id, abort.signal);
        if (report) update(report);
        done = !!report || read.attempts >= briefRetries;
      } catch (error) {
        abort.signal.throwIfAborted();
        failure = error;
        failed.add(read);
      }
      // Keep a newer notice that arrived during the request.
      if (pending.get(id) !== read) continue;
      const now = Date.now();
      if (done || read.expiresAt <= now) pending.delete(id);
      else
        read.due = now + (read.attempts++ < briefRetries ? 5000 : retryDelay);
    }

    save();
    if (changed) {
      await publish();
      onChange();
    }
    if (failure) throw failure;
  }

  function update(report: SpinReport) {
    const previous = cached.get(report.id);
    cached.set(report.id, { ...report, observedAt: Date.now() });
    if (!previous || !isDeepStrictEqual(spinReport.parse(previous), report))
      changed = true;
  }

  async function publish() {
    const cutoff = new Date(Date.now() - SPIN_MATCHING_HORIZON).toISOString();
    for (const [id, { eventAt }] of cached)
      if (eventAt < cutoff) cached.delete(id);

    const published = await db
      .collection("spinEvents")
      .where("eventAt", ">=", cutoff)
      .get();
    for (const doc of published.docs) {
      const local = cached.get(doc.id);
      if (local)
        cached.set(doc.id, await syncSpinReport(doc, local, catalog.revision));
    }

    const events = [...cached.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((report) => spinReport.parse(report));
    catalog.reports = events.map((event) => ({ event, hash: hash(event) }));
    catalog.revision = hash(events);
    changed = false;
  }

  return { catalog, start };
}
