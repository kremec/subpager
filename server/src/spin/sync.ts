import type { Firestore } from "firebase-admin/firestore";

import { createErrorReporter } from "@/log";
import { schedule } from "@/schedule";
import { SPIN_MATCHING_HORIZON, updateSpinReport } from "@/spin";
import { readCache, writeCache } from "@/spin/cache";
import {
  hasSpinReport,
  parseSpinDetail,
  parseSpinFeed,
  publicSpinEvent,
  spinReportedAtUtc,
  spinRevision,
} from "@/spin/feed";
import {
  mergeDetail,
  mergeFeedItem,
  mergePeerReport,
  normalizeReport,
} from "@/spin/merge-reports";
import {
  storedNotice,
  storedSpinEvent,
  type SpinNotice,
  type StoredSpinEvent,
} from "@/types/spin/cache";
import type { SpinRegions, SpinReport } from "@/types/spin/catalog";
import type { SpinEvent } from "@shared/events";

const hour = 3_600_000;
const retry = 300_000;

const cutoff = () => Date.now() - SPIN_MATCHING_HORIZON;

export class SpinSync {
  private archived = new Map<string, StoredSpinEvent>();
  private municipalities = new Set<string>();
  private timer = schedule(
    () => {
      let at = this.pollAt;
      for (const { due } of this.notices.values()) at = Math.min(at, due);
      return { at };
    },
    () => this.run(),
  );
  private notices = new Map<string, SpinNotice>();
  private pollAt = 0;
  private recoverAll = false;
  private changed = true;
  private abort = new AbortController();
  private report = createErrorReporter("SPIN sync");
  reports: SpinReport[] = [];
  revision = "";

  constructor(
    private db: Firestore,
    private url: string,
    private onChange: () => void,
    private cachePath: string,
  ) {}

  start() {
    this.timer.wake();
  }

  recover() {
    this.recoverAll = true;
    this.pollAt = 0;
    this.timer.wake();
  }

  notify(id: string) {
    const now = Date.now();
    const due = Math.min(this.notices.get(id)?.due ?? Infinity, now + 1000);
    this.notices.set(id, {
      due,
      attempts: 0,
      expiresAt: now + SPIN_MATCHING_HORIZON,
    });
    this.timer.wake();
  }

  stop() {
    this.abort.abort();
    return this.timer.stop();
  }

  private async run() {
    try {
      const failure = await this.refresh();
      this.report(failure ? String(failure) : null);
    } catch (error) {
      if (this.abort.signal.aborted) return;
      this.report(error instanceof Error ? error.message : String(error));
      const retryAt = Date.now() + retry;
      this.pollAt =
        this.pollAt <= Date.now() ? retryAt : Math.min(this.pollAt, retryAt);
      for (const notice of this.notices.values())
        if (notice.due <= Date.now()) notice.due = retryAt;
    }
  }

  private async refresh() {
    if (!this.municipalities.size) await this.load();
    this.prune();
    const ids = new Set<string>();
    const poll = this.pollAt <= Date.now();
    const feedError = poll ? await this.pollFeed(ids) : undefined;
    const batch = new Map(
      [...this.notices].filter(([, notice]) => notice.due <= Date.now()),
    );
    if (batch.size) await this.persistPending();
    for (const id of batch.keys()) ids.add(id);
    const detailError = await this.refreshDetails(ids, batch);
    if (this.abort.signal.aborted) return;
    this.prune();
    if (this.changed || ids.size) await this.commit();
    if (batch.size) await this.persistPending();
    const failure = detailError ?? feedError;
    if (failure && poll)
      this.pollAt = Math.min(this.pollAt, Date.now() + retry);
    return failure;
  }

  private async pollFeed(ids: Set<string>) {
    const recover = this.recoverAll;
    this.recoverAll = false;
    if (recover) this.changed = true;
    this.pollAt = Date.now() + hour;
    let failure: unknown;
    try {
      await this.readFeed();
    } catch (error) {
      failure = error;
    }
    // Cached details can still be refreshed when RSS is unavailable.
    for (const event of this.archived.values())
      if (recover || (event.nextDetailAt && event.nextDetailAt <= Date.now()))
        ids.add(event.id);
    return failure;
  }

  private async refreshDetails(
    ids: Set<string>,
    batch: Map<string, SpinNotice>,
  ) {
    let failure: unknown;
    for (const id of ids) {
      if (this.abort.signal.aborted) return;
      const notice = batch.get(id);
      let done = false;
      try {
        const available = await this.refreshDetail(id);
        // An empty public response gets two brief retries. Network failures
        // keep retrying every five minutes until the notice expires.
        done = available || (notice?.attempts ?? 0) >= 2;
      } catch (error) {
        failure = error;
        const previous = this.archived.get(id);
        if (previous) previous.nextDetailAt = Date.now() + retry;
      }
      // Never consume a newer notice received during this request.
      if (!notice || this.notices.get(id) !== notice) continue;
      if (done || notice.expiresAt <= Date.now()) this.notices.delete(id);
      else {
        notice.attempts++;
        notice.due = Date.now() + (notice.attempts <= 2 ? 5000 : retry);
      }
    }
    return failure;
  }

  private async commit() {
    // Persist new details even if Firestore is offline, including any peer corrections.
    try {
      if (this.changed) await this.updateConfirmed();
    } finally {
      await writeCache(this.cachePath, [...this.archived.values()]);
    }
    if (this.changed) {
      this.publish();
      this.changed = false;
    }
  }

  private async refreshDetail(id: string) {
    const response = await this.get(
      `https://spin3.sos112.si/api/javno/lokacija/${id}`,
    );
    const fields = parseSpinDetail(await response.json());
    const available = !!fields.reportedAtLocal && !!fields.municipality;
    const previous = this.archived.get(id);
    if (!previous && !available) return false;
    const eventAt =
      previous?.eventAt ?? spinReportedAtUtc(fields.reportedAtLocal!);
    if (Date.parse(eventAt) < cutoff()) return true;
    const event = mergeDetail(
      previous,
      { id, eventAt, fields },
      this.municipalities,
      Date.now(),
    );
    this.archived.set(id, { ...event, nextDetailAt: this.nextDetail(event) });
    if (
      !previous ||
      spinRevision(publicSpinEvent(previous)) !==
        spinRevision(publicSpinEvent(event))
    )
      this.changed = true;
    return available;
  }

  private async get(url: string): Promise<Response> {
    const response = await fetch(url, {
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(20_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`SPIN HTTP ${response.status}`);
    }
    return response;
  }

  private async load(): Promise<void> {
    const pending = await readCache(`${this.cachePath}.pending`, storedNotice);
    for (const { id, expiresAt } of pending) {
      if (expiresAt <= Date.now() || this.notices.has(id)) continue;
      this.notices.set(id, { expiresAt, due: Date.now(), attempts: 3 });
    }
    if (this.notices.size) await this.persistPending();
    const response = await this.get(
      "https://spin3.sos112.si/api/javno/odObmocje",
    );
    const { value }: SpinRegions = await response.json();
    const municipalities = new Set(
      value
        .flatMap((region) =>
          region.items.map((item) => item.naziv.trim().toLowerCase()),
        )
        .filter(Boolean),
    );
    if (!municipalities.size)
      throw new Error("Empty SPIN municipality catalog");
    const events = await readCache(this.cachePath, storedSpinEvent);
    this.municipalities = municipalities;
    for (const event of events)
      this.archived.set(event.id, normalizeReport(event, municipalities));
  }

  private publish(): void {
    const events = [...this.archived.values()]
      .filter(
        (event) =>
          event.description ||
          (event.latitude !== undefined &&
            event.longitude !== undefined &&
            !!event.municipality),
      )
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(publicSpinEvent);
    this.reports = events.map((event) => ({
      event,
      hash: spinRevision(event),
    }));
    this.revision = spinRevision(events);
    this.onChange();
  }

  private prune(): void {
    const oldest = cutoff();
    for (const [id, event] of this.archived) {
      if (Date.parse(event.eventAt) < oldest) {
        this.archived.delete(id);
        this.changed = true;
      }
    }
  }

  private async persistPending(): Promise<void> {
    await writeCache(
      `${this.cachePath}.pending`,
      [...this.notices].map(([id, { expiresAt }]) => ({ id, expiresAt })),
    );
  }

  private async updateConfirmed(): Promise<void> {
    const snapshot = await this.db
      .collection("spinEvents")
      .where("eventAt", ">=", new Date(cutoff()).toISOString())
      .get();
    for (const doc of snapshot.docs) {
      const event = this.archived.get(doc.id);
      if (!event) continue;
      const current = publicSpinEvent({
        ...doc.data(),
        id: doc.id,
      } as SpinEvent);
      const { report, cached } = mergePeerReport(
        event,
        current,
        doc.updateTime.toMillis(),
        this.municipalities,
      );
      this.archived.set(doc.id, cached);
      if (spinRevision(report) === spinRevision(current)) continue;
      await this.db.runTransaction((tx) =>
        updateSpinReport(tx, doc, report, { previousRevision: this.revision }),
      );
    }
  }

  private nextDetail(event: SpinEvent): number {
    const now = Date.now();
    const occurred = Date.parse(event.eventAt);
    if (now >= occurred + 48 * hour) return 0;
    if (!hasSpinReport(event, this.municipalities))
      return Math.min(this.pollAt || now + hour, occurred + 48 * hour);
    return now < occurred + 24 * hour
      ? occurred + 24 * hour
      : occurred + 48 * hour;
  }

  private async readFeed() {
    const response = await this.get(this.url);
    const items = parseSpinFeed(await response.text());
    const now = Date.now();
    for (const item of items) {
      if (Date.parse(item.eventAt) < cutoff()) continue;
      const event = mergeFeedItem(
        this.archived.get(item.id),
        item,
        this.municipalities,
        now,
      );
      if (!event) continue;
      this.archived.set(item.id, event);
      this.changed = true;
    }
  }
}
