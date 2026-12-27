import type { SpinRegions, SpinReport } from "@/types/spin/catalog";
import {
  storedNotice,
  storedSpinEvent,
  type SpinNotice,
  type StoredSpinEvent,
} from "@/types/spin/cache";
import type { SpinEvent } from "@shared/events";
import { readCache, writeCache } from "@/spin/cache";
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

const cutoff = () => Date.now() - SPIN_MATCHING_HORIZON;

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
    this.pollAt = Date.now() + hour;
    let failure: unknown;
    try {
      await this.readFeed();
      if (recover) this.changed = true;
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
    const event = {
      id,
      title: "SPIN",
      eventAt,
      ...previous,
      ...fields,
      description: fields.description ?? "",
    };
    const description = this.normalize(event);
    // A detail can identify a municipality the RSS catalog didn't know.
    if (!description && previous?.description) {
      event.description = previous.description;
      if (!this.normalize(event)) delete event.descriptionAt;
    }
    const now = Date.now();
    this.archived.set(id, {
      ...event,
      ...(Object.keys(fields).length > 0 && { observedAt: now }),
      ...(description && { descriptionAt: now }),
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
    for (const event of events) {
      this.normalize(event);
      this.archived.set(event.id, event);
    }
  }

  // SPIN sometimes puts a town name in the narrative field. Normalize it
  // before merging so a placeholder never replaces a real report.
  private normalize(event: SpinEvent) {
    const name = event.description.trim();
    if (this.municipalities.has(name.toLowerCase())) {
      event.municipality ||= name;
      event.description = "";
    } else if (!hasSpinReport(event)) event.description = "";
    return event.description;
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
      // Coordinates and the narrative can be corrected independently.
      const updatedAt = doc.updateTime.toMillis();
      const newer = updatedAt > (event.observedAt ?? 0);
      const peer = { ...current };
      this.normalize(peer);
      const report = publicSpinEvent({
        ...peer,
        ...(!newer && event),
        description: event.description,
      });
      // Validate both texts against the final municipality before comparing ages.
      const published = this.normalize({
        ...report,
        description: peer.description,
      });
      const usePublished =
        published &&
        (!report.description || updatedAt > (event.descriptionAt ?? 0));
      if (usePublished) report.description = published;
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
      if (Date.parse(item.eventAt) < cutoff()) continue;
      const previous = this.archived.get(item.id);
      const rssRevision = spinRevision(item);
      if (previous?.rssRevision === rssRevision) continue;
      const event = { ...previous, ...item };
      const description = this.normalize(event);
      this.archived.set(event.id, {
        ...event,
        description: description || previous?.description || "",
        ...(description && { descriptionAt: now }),
        rssRevision,
        nextDetailAt: now,
        observedAt: now,
      });
      this.changed = true;
    }
  }
}
