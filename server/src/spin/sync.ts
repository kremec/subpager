import type { SpinEvent } from "../../../shared/events";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import type { Firestore } from "firebase-admin/firestore";
import { createErrorReporter, logError } from "../log";
import { isObject } from "../radio/decoder";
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

interface StoredSpinEvent extends SpinEvent {
  nextDetailAt: number;
  rssRevision?: string;
  observedAt?: number;
  descriptionAt?: number;
}

export class SpinSync {
  private archived = new Map<string, StoredSpinEvent>();
  private municipalities = new Set<string>();
  private loaded = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;

  private notices = new Map<
    string,
    { due: number; attempts: number; expiresAt: number }
  >();
  private pollAt = 0;
  private recoverAll = false;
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
        this.running = this.refresh()
          .then((failure) => this.report(failure ? String(failure) : null))
          .catch((error) => {
            if (this.abort.signal.aborted) return;
            this.report(error instanceof Error ? error.message : String(error));
            const retryAt = Date.now() + retry;
            this.pollAt = Math.min(this.pollAt || Infinity, retryAt);
            for (const notice of this.notices.values())
              if (notice.due <= Date.now()) notice.due = retryAt;
          })
          .finally(() => {
            this.running = undefined;
            this.schedule();
          });
      },
      Math.max(0, next - Date.now()),
    );
  }

  private async refresh() {
    if (!this.loaded) await this.load();
    const recover = this.recoverAll;
    this.recoverAll = false;
    this.prune();
    const now = Date.now();
    const poll = this.pollAt <= now;
    let failure: unknown;
    let changed = false;
    if (poll) {
      this.pollAt = now + hour;
      try {
        await this.readFeed();
        changed = true;
      } catch (error) {
        failure = error;
      }
    }
    const ids = new Set<string>();
    if (poll) {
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
      const notice = batch.get(id);
      let available = false;
      let failed = false;
      try {
        const result = await this.refreshDetail(id);
        available = result.available;
        if (result.changed) changed = true;
      } catch (error) {
        failed = true;
        failure = error;
        const previous = this.archived.get(id);
        if (previous) previous.nextDetailAt = Date.now() + retry;
      }
      // A newer notice might have arrived while this detail was in flight.
      if (!notice || this.notices.get(id) !== notice) continue;
      if (
        available ||
        (!failed && notice.attempts >= 2) ||
        notice.expiresAt <= Date.now()
      )
        this.notices.delete(id);
      else notice.due = Date.now() + (++notice.attempts <= 2 ? 5000 : retry);
    }
    if (this.abort.signal.aborted) return;
    if (changed) {
      await this.persist();
      await this.updateConfirmed();
      this.publish();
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
    if (!previous && !available) return { available: false, changed: false };
    const eventAt =
      previous?.eventAt ?? spinReportedAtUtc(fields.reportedAtLocal!);
    if (Date.parse(eventAt) < Date.now() - SPIN_MATCHING_HORIZON)
      return { available: true, changed: false };
    const event = {
      id,
      title: "SPIN",
      eventAt,
      ...previous,
      ...fields,
      description:
        fields.description ??
        (previous && hasSpinReport(previous, this.municipalities)
          ? previous.description
          : (fields.municipality ?? previous?.description ?? "")),
    };
    this.storeDetail(event, fields, Date.now());
    const changed =
      !previous ||
      spinRevision(publicSpinEvent(previous)) !==
        spinRevision(publicSpinEvent(event));
    return { available, changed };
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
    const payload: unknown = await response.json();
    if (!isObject(payload) || !Array.isArray(payload.value)) {
      throw new Error("Invalid SPIN municipality catalog");
    }
    const municipalities = new Set<string>();
    for (const region of payload.value) {
      if (!isObject(region) || !Array.isArray(region.items)) {
        throw new Error("Invalid SPIN municipality catalog");
      }
      for (const municipality of region.items) {
        if (
          !municipality ||
          typeof municipality.naziv !== "string" ||
          !municipality.naziv.trim()
        ) {
          throw new Error("Invalid SPIN municipality catalog");
        }
        municipalities.add(municipality.naziv.trim());
      }
    }
    if (!municipalities.size)
      throw new Error("Empty SPIN municipality catalog");
    const events = await this.readCache(this.cachePath);
    const archived = new Map<string, StoredSpinEvent>();
    for (const event of events) {
      if (
        !isObject(event) ||
        typeof event.id !== "string" ||
        !/^\d+$/.test(event.id) ||
        archived.has(event.id) ||
        typeof event.title !== "string" ||
        typeof event.description !== "string" ||
        typeof event.eventAt !== "string" ||
        !Number.isFinite(Date.parse(event.eventAt)) ||
        typeof event.nextDetailAt !== "number" ||
        !Number.isFinite(event.nextDetailAt) ||
        event.nextDetailAt < 0 ||
        (event.rssRevision !== undefined &&
          typeof event.rssRevision !== "string")
      ) {
        logError("Skipping invalid SPIN cache entry");
        continue;
      }
      if (!event.municipality && municipalities.has(event.description.trim()))
        event.municipality = event.description.trim();
      archived.set(event.id, event as unknown as StoredSpinEvent);
    }
    this.archived = archived;
    this.municipalities = municipalities;
    this.loaded = true;
  }

  private async readCache(path: string): Promise<unknown[]> {
    try {
      const data: unknown = JSON.parse(await readFile(path, "utf8"));
      if (Array.isArray(data)) return data;
    } catch (error) {
      if (isObject(error) && error.code === "ENOENT") return [];
      if (!(error instanceof SyntaxError)) throw error;
    }
    logError("Ignoring invalid SPIN cache: " + path);
    return [];
  }

  private async loadPending(): Promise<void> {
    const pending = await this.readCache(this.cachePath + ".pending");
    for (const entry of pending) {
      if (
        !isObject(entry) ||
        typeof entry.id !== "string" ||
        !/^[1-9]\d*$/.test(entry.id) ||
        !Number.isSafeInteger(Number(entry.id)) ||
        typeof entry.expiresAt !== "number" ||
        !Number.isFinite(entry.expiresAt)
      ) {
        logError("Skipping invalid SPIN notice");
        continue;
      }
      if (entry.expiresAt > Date.now()) {
        if (!this.notices.has(entry.id))
          this.notices.set(entry.id, {
            expiresAt: entry.expiresAt,
            due: Date.now(),
            attempts: 3,
          });
      }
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
      if (Date.parse(event.eventAt) < cutoff) this.archived.delete(id);
    }
  }

  private async persist(): Promise<void> {
    this.prune();
    await this.persistFile(this.cachePath, [...this.archived.values()]);
  }

  private async persistPending(): Promise<void> {
    await this.persistFile(
      `${this.cachePath}.pending`,
      [...this.notices].map(([id, { expiresAt }]) => ({ id, expiresAt })),
    );
  }

  private async persistFile(path: string, value: unknown): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.tmp`;
    const file = await open(temporary, "w", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(value)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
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

  private storeDetail(
    event: SpinEvent,
    fields: Partial<SpinEvent>,
    now: number,
  ) {
    this.archived.set(event.id, {
      ...event,
      ...(Object.keys(fields).length > 0 && { observedAt: now }),
      ...(fields.description && { descriptionAt: now }),
      nextDetailAt: this.nextDetail(event),
    });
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
    }
  }
}
