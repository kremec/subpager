import type { SpinRegions, SpinReport } from "@/types/spin/catalog";
import type { SpinNotice, StoredSpinEvent } from "@/types/spin/cache";
import type { SpinEvent } from "@shared/events";
import { readEvents, readNotices, writeCache } from "@/spin/cache";
import type { Firestore } from "firebase-admin/firestore";
import { createErrorReporter } from "@/log";
import { SPIN_MATCHING_HORIZON, updateSpinReport } from "@/spin";
import {
  hasSpinReport,
  parseSpinDetail,
  parseSpinFeed,
  publicSpinEvent,
  spinReportedAtUtc,
  spinRevision,
} from "@/spin/feed";

const hour = 3_600_000;
const retry = 300_000;
const fastRetry = 5000;

export class SpinSync {
  private archived = new Map<string, StoredSpinEvent>();
  private municipalities = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;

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
    this.schedule();
  }

  recover() {
    this.recoverAll = true;
    this.pollAt = 0;
    this.schedule();
  }

  notify(id: string) {
    const now = Date.now();
    const due = Math.min(this.notices.get(id)?.due ?? Infinity, now + 1000);
    this.notices.set(id, {
      due,
      attempts: 0,
      expiresAt: now + SPIN_MATCHING_HORIZON,
    });
    this.schedule();
  }

  async stop() {
    this.abort.abort();
    clearTimeout(this.timer);
    await this.running;
  }

  // One timer serializes live lookups, hourly polls and all cache writes.
  private schedule() {
    if (this.abort.signal.aborted || this.running) return;
    clearTimeout(this.timer);
    let next = this.pollAt;
    for (const notice of this.notices.values())
      next = Math.min(next, notice.due);
    this.timer = setTimeout(
      () => {
        this.running = this.run();
      },
      Math.max(0, next - Date.now()),
    );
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
    } finally {
      this.running = undefined;
      this.schedule();
    }
  }

  private async refresh() {
    if (!this.municipalities.size) await this.load();
    this.prune();
    const batch = new Map<string, SpinNotice | undefined>();
    let feedError: unknown;
    if (this.pollAt <= Date.now()) {
      const recover = this.recoverAll;
      this.recoverAll = false;
      this.changed ||= recover;
      this.pollAt = Date.now() + hour;
      try {
        await this.readFeed();
      } catch (error) {
        feedError = error;
      }
      // A scheduled lookup joins the same queue, skipping the fast live retries.
      const due = Date.now();
      for (const { id, eventAt, nextDetailAt } of this.archived.values()) {
        if (!recover && (!nextDetailAt || nextDetailAt > due)) continue;
        const notice = this.notices.get(id);
        if (notice && notice.expiresAt > due) {
          // Fetch coordinates before publishing RSS, without spending a
          // pending live debounce or fast retry on the scheduled lookup.
          if (notice.attempts > 2 || notice.due > due + fastRetry)
            notice.due = due;
          else batch.set(id, undefined);
        } else
          this.notices.set(id, {
            due,
            attempts: 3,
            expiresAt: Date.parse(eventAt) + SPIN_MATCHING_HORIZON,
          });
      }
    }
    for (const [id, notice] of this.notices)
      if (notice.due <= Date.now()) batch.set(id, notice);
    if (batch.size) await this.persistPending();
    let failure = feedError;
    for (const [id, notice] of batch) {
      if (this.abort.signal.aborted) return;
      if (notice && notice.expiresAt <= Date.now()) {
        if (this.notices.get(id) === notice) this.notices.delete(id);
        continue;
      }
      let done = false;
      try {
        done = (await this.refreshDetail(id)) || (notice?.attempts ?? 0) >= 2;
      } catch (error) {
        failure = error;
      }
      // Never consume a newer notice received during this request.
      if (!notice || this.notices.get(id) !== notice) continue;
      if (done || notice.expiresAt <= Date.now()) this.notices.delete(id);
      else {
        notice.attempts++;
        notice.due = Date.now() + (notice.attempts <= 2 ? fastRetry : retry);
      }
    }
    if (this.abort.signal.aborted) return;
    this.prune();
    if (this.changed || batch.size) await this.commit();
    if (batch.size) await this.persistPending();
    if (feedError) this.pollAt = Math.min(this.pollAt, Date.now() + retry);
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
    if (Date.parse(eventAt) < Date.now() - SPIN_MATCHING_HORIZON) return true;
    const narrative =
      previous && hasSpinReport(previous, this.municipalities)
        ? previous.description
        : undefined;
    const event = {
      id,
      title: "SPIN",
      eventAt,
      ...previous,
      ...fields,
      description: fields.description ?? narrative ?? "",
    };
    const now = Date.now();
    this.archived.set(id, {
      ...event,
      ...(Object.keys(fields).length > 0 && { observedAt: now }),
      ...(fields.description && { descriptionAt: now }),
      nextDetailAt: this.nextDetail(event),
    });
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
    await this.loadPending();
    if (this.notices.size) await this.persistPending();
    const response = await this.get(
      "https://spin3.sos112.si/api/javno/odObmocje",
    );
    const { value }: SpinRegions = await response.json();
    const municipalities = new Set(
      value
        .flatMap((region) => region.items.map((item) => item.naziv.trim()))
        .filter(Boolean),
    );
    if (!municipalities.size)
      throw new Error("Empty SPIN municipality catalog");
    const archived = await readEvents(this.cachePath, municipalities);
    this.archived = archived;
    this.municipalities = municipalities;
  }

  private async loadPending(): Promise<void> {
    for (const entry of await readNotices(this.cachePath)) {
      if (entry.expiresAt <= Date.now() || this.notices.has(entry.id)) continue;
      this.notices.set(entry.id, {
        expiresAt: entry.expiresAt,
        due: Date.now(),
        attempts: 3,
      });
    }
  }

  private publish(): void {
    const events = [...this.archived.values()]
      .filter(
        (event) =>
          hasSpinReport(event, this.municipalities) ||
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
    const cutoff = Date.now() - SPIN_MATCHING_HORIZON;
    for (const [id, event] of this.archived) {
      if (Date.parse(event.eventAt) < cutoff) {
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
      .where(
        "eventAt",
        ">=",
        new Date(Date.now() - SPIN_MATCHING_HORIZON).toISOString(),
      )
      .get();
    for (const doc of snapshot.docs) {
      const event = this.archived.get(doc.id);
      if (!event) continue;
      const current = publicSpinEvent({
        ...doc.data(),
        id: doc.id,
      } as SpinEvent);
      // Coordinates and the narrative can be corrected independently.
      const updatedAt = doc.updateTime.toMillis();
      const newer = updatedAt > (event.observedAt ?? 0);
      const report = newer
        ? { ...current }
        : publicSpinEvent({ ...current, ...event });
      const published = hasSpinReport(current, this.municipalities);
      const local = hasSpinReport(event, this.municipalities);
      const usePublished =
        published && (!local || updatedAt > (event.descriptionAt ?? 0));
      if (usePublished) report.description = current.description;
      else if (local) report.description = event.description;
      // Preserve cache scheduling, but don't mix stale coordinates into a newer report.
      this.archived.set(doc.id, {
        ...report,
        nextDetailAt: event.nextDetailAt,
        rssRevision: event.rssRevision,
        observedAt: newer ? updatedAt : event.observedAt,
        descriptionAt: usePublished ? updatedAt : event.descriptionAt,
      });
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
      return Math.min(now + hour, occurred + 48 * hour);
    return now < occurred + 24 * hour
      ? occurred + 24 * hour
      : occurred + 48 * hour;
  }

  private async readFeed() {
    const response = await this.get(this.url);
    const items = parseSpinFeed(await response.text());
    const now = Date.now();
    for (const item of items) {
      if (Date.parse(item.eventAt) < now - SPIN_MATCHING_HORIZON) continue;
      const previous = this.archived.get(item.id);
      const rssRevision = spinRevision(item);
      if (previous?.rssRevision === rssRevision) continue;
      const event = {
        ...previous,
        ...item,
        rssRevision,
        nextDetailAt: now,
      };
      if (
        !event.municipality &&
        this.municipalities.has(item.description.trim())
      )
        event.municipality = item.description.trim();
      event.observedAt = now;
      if (hasSpinReport(item, this.municipalities)) {
        event.descriptionAt = now;
      } else if (previous && hasSpinReport(previous, this.municipalities)) {
        event.description = previous.description;
      }
      this.archived.set(event.id, event);
      this.changed = true;
    }
  }
}
