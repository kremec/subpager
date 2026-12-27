import { isDeepStrictEqual } from "node:util";
import type { Firestore } from "firebase-admin/firestore";

import { createErrorReporter, errorMessage } from "@/log";
import { SPIN_MATCHING_HORIZON } from "@/pager/event-job";
import { schedule } from "@/schedule";
import { readCache, writeCache } from "@/spin/cache";
import { fetchDetail, fetchFeed, fetchMunicipalities } from "@/spin/client";
import { hasNarrative, publicSpinEvent, spinRevision } from "@/spin/event";
import { spinReportedAtUtc } from "@/spin/feed";
import {
  mergeDetail,
  mergeFeedItem,
  normalizeReport,
} from "@/spin/merge-reports";
import { noticeDelay, retryDelay, SpinNotices } from "@/spin/notices";
import { reconcileSpinReport } from "@/spin/publish";
import {
  storedSpinEvent,
  type SpinNotice,
  type StoredSpinEvent,
} from "@/types/spin/cache";
import type { CatalogEntry, SpinCatalog } from "@/types/spin/catalog";
import type { SpinEvent } from "@shared/events";

const hour = 3_600_000;
const cutoff = () => Date.now() - SPIN_MATCHING_HORIZON;

export class SpinSync implements SpinCatalog {
  reports: CatalogEntry[] = [];
  revision = "";

  private archived = new Map<string, StoredSpinEvent>();
  private municipalities = new Set<string>();
  private notices: SpinNotices;
  private pollAt = 0; // Poll immediately on startup and after reconnects.
  private onChange?: () => void;
  private recoverAll = false;
  private changed = true;
  private abort = new AbortController();
  private reportError = createErrorReporter("SPIN sync");
  private timer = schedule(
    () => ({ at: Math.min(this.pollAt, this.notices.nextDue()) }),
    () => this.run(),
  );

  constructor(
    private db: Firestore,
    private url: string,
    private cachePath: string,
  ) {
    this.notices = new SpinNotices(`${cachePath}.pending`);
  }

  start(onChange: () => void) {
    this.onChange = onChange;
    this.timer.wake();
  }

  recover() {
    this.recoverAll = true;
    this.pollAt = 0;
    this.timer.wake();
  }

  notify(id: string) {
    this.notices.add(id);
    this.timer.wake();
  }

  async stop() {
    this.abort.abort();
    await this.timer.stop();
    // A notice can arrive before startup finishes or during a detail fetch.
    // Merge with disk so an interrupted batch remains eligible after restart.
    if (this.notices.nextDue() !== Infinity)
      await this.notices
        .syncWithDisk()
        .catch((error) => this.reportError(errorMessage(error)));
  }

  private async run() {
    try {
      const failure = await this.refresh();
      this.reportError(failure ? String(failure) : null);
    } catch (error) {
      if (this.abort.signal.aborted) return;
      this.reportError(errorMessage(error));
      const retryAt = Date.now() + retryDelay;
      this.pollAt =
        this.pollAt <= Date.now() ? retryAt : Math.min(this.pollAt, retryAt);
      this.notices.deferDue(retryAt);
    }
  }

  private async refresh() {
    if (!this.municipalities.size) await this.load();
    this.prune();
    const started = Date.now();
    const fresh = new Set<string>();
    const backlog = new Set<string>();
    const poll = this.pollAt <= started;
    let failure = poll ? await this.pollFeed(fresh, backlog) : undefined;

    do {
      // Save before fetching. Only clear settled notices after caching the results.
      const batch = this.notices.due();
      if (batch.size) await this.notices.save();
      for (const id of batch.keys()) fresh.add(id);

      // Keep short scans atomic. During a long recovery, publish new evidence
      // promptly and finish the older detail checks in the next batch.
      const ids = fresh.union(backlog);
      for (const id of ids) {
        if (this.abort.signal.aborted) return;
        fresh.delete(id);
        backlog.delete(id);
        const error = await this.checkDetail(id, batch.get(id));
        if (error) failure = error;
        if (fresh.size) continue;
        if (this.notices.nextDue() <= Date.now()) break;
        if (batch.size && Date.now() - started >= noticeDelay) break;
      }
      if (this.abort.signal.aborted) return;
      // A notice arrived mid-scan. Include it in this commit.
      if (backlog.size && !batch.size) continue;

      this.prune();
      if (this.changed || ids.size) await this.commit();
      if (batch.size) await this.notices.save();
    } while (backlog.size);

    if (failure && poll)
      this.pollAt = Math.min(this.pollAt, Date.now() + retryDelay);
    return failure;
  }

  private async checkDetail(id: string, notice?: SpinNotice) {
    try {
      const available = await this.refreshDetail(id);
      this.notices.settle(id, notice, available ? "available" : "empty");
    } catch (error) {
      const previous = this.archived.get(id);
      if (previous) previous.nextDetailAt = Date.now() + retryDelay;
      this.notices.settle(id, notice, "failed");
      return error;
    }
  }

  private async load(): Promise<void> {
    await this.notices.syncWithDisk();
    const municipalities = await fetchMunicipalities(this.abort.signal);
    const events = await readCache(this.cachePath, storedSpinEvent);
    this.municipalities = municipalities;
    for (const event of events)
      this.archived.set(event.id, normalizeReport(event, municipalities));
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

  private async pollFeed(fresh: Set<string>, backlog: Set<string>) {
    // A reconnect during the fetch must trigger another recovery pass.
    const recover = this.recoverAll;
    this.recoverAll = false;
    // Reconcile with peers after reconnecting even if the feed is unchanged.
    if (recover) this.changed = true;
    this.pollAt = Date.now() + hour;

    let error: unknown;
    try {
      await this.readFeed(fresh);
    } catch (cause) {
      error = cause;
    }

    // Cached details can still be refreshed when RSS is unavailable.
    for (const event of this.archived.values())
      if (recover || (event.nextDetailAt && event.nextDetailAt <= Date.now()))
        backlog.add(event.id);
    return error;
  }

  private async readFeed(fresh: Set<string>) {
    const items = await fetchFeed(this.url, this.abort.signal);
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
      fresh.add(item.id);
      this.changed = true;
    }
  }

  private async refreshDetail(id: string) {
    const fields = await fetchDetail(id, this.abort.signal);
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
    this.archived.set(id, { ...event, nextDetailAt: this.nextDetailAt(event) });
    if (
      !previous ||
      !isDeepStrictEqual(publicSpinEvent(previous), publicSpinEvent(event))
    )
      this.changed = true;
    return available;
  }

  // Recheck sparse reports at the next poll and written reports at 24 and 48 hours.
  private nextDetailAt(event: SpinEvent): number {
    const now = Date.now();
    const occurred = Date.parse(event.eventAt);
    if (now >= occurred + 48 * hour) return 0;
    // A reconnect can reset pollAt to zero (poll now). For details, zero means never.
    if (!hasNarrative(event, this.municipalities))
      return Math.min(this.pollAt || now + hour, occurred + 48 * hour);
    return now < occurred + 24 * hour
      ? occurred + 24 * hour
      : occurred + 48 * hour;
  }

  private async commit() {
    // Keep details and peer corrections even if Firestore fails midway.
    try {
      if (this.changed) await this.reconcilePublished();
    } finally {
      await writeCache(this.cachePath, [...this.archived.values()]);
    }
    if (this.changed) {
      this.publish();
      this.changed = false;
    }
  }

  private async reconcilePublished(): Promise<void> {
    const snapshot = await this.db
      .collection("spinEvents")
      .where("eventAt", ">=", new Date(cutoff()).toISOString())
      .get();
    for (const doc of snapshot.docs) {
      const event = this.archived.get(doc.id);
      if (!event) continue;
      const cached = await reconcileSpinReport(
        doc,
        event,
        this.municipalities,
        this.revision,
      );
      this.archived.set(doc.id, cached);
    }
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
    this.onChange?.();
  }
}
