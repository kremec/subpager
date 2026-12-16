import type { SpinEvent } from "../../../shared/events";
import {
  readEvents,
  readNotices,
  writeCache,
  type StoredSpinEvent,
} from "./cache";
import type { Firestore } from "firebase-admin/firestore";
import { createErrorReporter } from "../log";
import { SPIN_MATCHING_HORIZON, updateSpinReport } from "./index";
import {
  hasSpinReport,
  parseSpinDetail,
  parseSpinFeed,
  publicSpinEvent,
  spinReportedAtUtc,
  spinRevision,
} from "./feed";

const hour = 3_600_000;
const retry = 300_000;

export class SpinSync {
  private archived = new Map<string, StoredSpinEvent>();
  private municipalities = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;

  private notices = new Map<
    string,
    { due: number; attempts: number; expiresAt: number }
  >();
  private pollAt = 0;
  private recoverAll = false;
  private changed = true;
  private abort = new AbortController();
  private report = createErrorReporter("SPIN sync");
  events: SpinEvent[] = [];
  reports: string[] = [];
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
    const recover = this.recoverAll;
    this.recoverAll = false;
    this.prune();
    const now = Date.now();
    const poll = this.pollAt <= now;
    const ids = new Set<string>();
    let failure: unknown;
    if (poll) {
      this.pollAt = now + hour;
      try {
        await this.readFeed();
        if (recover) this.changed = true;
      } catch (error) {
        failure = error;
      }
      for (const event of this.archived.values())
        if (recover || (event.nextDetailAt && event.nextDetailAt <= Date.now()))
          ids.add(event.id);
    }
    const batch = new Map(
      [...this.notices].filter(([, notice]) => notice.due <= Date.now()),
    );
    if (batch.size) await this.persistPending();
    for (const id of batch.keys()) ids.add(id);

    for (const id of ids) {
      if (this.abort.signal.aborted) return;
      const available = await this.refreshDetail(id).catch((error) => {
        failure = error;
        const previous = this.archived.get(id);
        if (previous) previous.nextDetailAt = Date.now() + retry;
      });

      // A newer notice might have arrived while this detail was in flight.
      const notice = batch.get(id);
      if (!notice || this.notices.get(id) !== notice) continue;
      // After three attempts, retry only network or lookup failures.
      if (
        notice.expiresAt <= Date.now() ||
        (available !== undefined && (available || notice.attempts >= 2))
      ) {
        this.notices.delete(id);
        continue;
      }
      notice.attempts++;
      notice.due = Date.now() + (notice.attempts <= 2 ? 5000 : retry);
    }
    if (this.abort.signal.aborted) return;
    this.prune();
    // Persist new details even if Firestore is offline, including any peer corrections.
    try {
      if (this.changed) await this.updateConfirmed();
    } finally {
      if (this.changed || ids.size)
        await writeCache(this.cachePath, [...this.archived.values()]);
    }
    if (this.changed) {
      this.publish();
      this.changed = false;
    }
    if (batch.size) await this.persistPending();
    if (failure && poll)
      this.pollAt = Math.min(this.pollAt, Date.now() + retry);
    return failure;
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
      description:
        fields.description ??
        narrative ??
        fields.municipality ??
        previous?.description ??
        "",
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
    if (!response.ok) throw new Error(`SPIN HTTP ${response.status}`);
    return response;
  }

  private async load(): Promise<void> {
    await this.loadPending();
    if (this.notices.size) await this.persistPending();
    const response = await this.get(
      "https://spin3.sos112.si/api/javno/odObmocje",
    );
    const { value }: { value: { items: { naziv: string }[] }[] } =
      await response.json();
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
    this.events = events;
    this.reports = events.map(spinRevision);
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
      const report =
        updatedAt > (event.observedAt ?? 0)
          ? { ...current }
          : publicSpinEvent({ ...current, ...event });
      const published = hasSpinReport(current, this.municipalities);
      const local = hasSpinReport(event, this.municipalities);
      if (published && (!local || updatedAt > (event.descriptionAt ?? 0)))
        report.description = current.description;
      else if (local) report.description = event.description;
      this.archived.set(doc.id, { ...event, ...report });
      if (spinRevision(report) === spinRevision(current)) continue;
      await this.db.runTransaction((tx) =>
        updateSpinReport(tx, doc, report, this.revision),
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
