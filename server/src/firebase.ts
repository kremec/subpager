import type { PagerReception } from "../../shared/events";
import { cert, initializeApp, type ServiceAccount } from "firebase-admin/app";
import {
  FieldPath,
  FieldValue,
  getFirestore,
  type DocumentSnapshot,
  type Transaction,
  type Firestore,
} from "firebase-admin/firestore";
import { regionOf, type Region } from "../../shared/event-filters";
import { dispatchRegion } from "./dispatch-region";
import { createErrorReporter } from "./log";
import { FirestoreUsers } from "./users";
import type { Config } from "./config";
import { queuePushJobs } from "./notifications/delivery";
import {
  notificationBatch,
  notificationReplacementDelayMs,
  notificationTtlMs,
  nextPushSession,
  type PushSession,
} from "./notifications/pager-notification";
import { type Outbox, type Reception } from "./outbox";
import { isObject, type Page } from "./radio/decoder";
import { orphanedSpinEvent, eventJob, SPIN_MATCHING_HORIZON } from "./spin";
import {
  canGroupPages,
  echoWindowMs,
  isEcho,
  normalizeContent,
  pagerDay,
} from "./pager-group";

export interface RicUnit {
  ric: number;
  unitName: string;
  region?: Region;
}
interface PagerEvent extends Omit<Page, "ric" | "receivedAt"> {
  receptions: PagerReception[];
}

function unitDetails(unit: DocumentSnapshot) {
  const name: unknown = unit.get("unitName");
  const unitName = typeof name === "string" ? name.trim() : undefined;
  const region = dispatchRegion(unitName, unit.get("region"));
  return { ...(unitName && { unitName }), ...(region && { region }) };
}

function matchEvent(events: DocumentSnapshot[], pagerEvent: PagerEvent) {
  const matches = [];
  for (const doc of events) {
    const candidate = doc.data() as PagerEvent | undefined;
    if (!candidate || !canGroupPages(candidate, pagerEvent)) continue;
    const { receptions } = candidate;
    // Deleted events still suppress echoes, but never gain new rows.
    if (isEcho(receptions, pagerEvent.receptions[0]!)) return "echo";
    if (doc.get("deleted") !== true)
      matches.push({ doc, content: candidate.content, receptions });
  }
  return matches.sort(
    (a, b) =>
      a.receptions[0]!.time.localeCompare(b.receptions[0]!.time) ||
      a.doc.id.localeCompare(b.doc.id),
  )[0];
}

export class FirebaseInputError extends Error {}

export class FirebaseBackend {
  constructor(
    readonly db: Firestore,
    readonly users = new FirestoreUsers(db),
  ) {}

  static async open(config: Config["firebase"]) {
    const account: unknown = await Bun.file(config.serviceAccountPath).json();
    if (!isObject(account) || account.project_id !== config.projectId)
      throw new Error(
        "Firebase service account project does not match projectId",
      );
    const app = initializeApp({
      projectId: config.projectId,
      credential: cert(account as ServiceAccount),
    });
    return new FirebaseBackend(getFirestore(app));
  }

  // Even two receivers finding no match must contend on the same day.
  private async readDay(tx: Transaction, day: string) {
    const index = await tx.get(this.db.collection("pagerDays").doc(day));
    const ids = index.get("eventIds") as string[] | undefined;
    const events = ids?.length
      ? await tx.getAll(
          ...ids.map((id) => this.db.collection("pagerEvents").doc(id)),
        )
      : [];
    return { index, events };
  }

  async ingest(raw: Reception) {
    if (raw.type === "tone") return;
    const { sourceId, ric, receivedAt, ...fields } = raw;
    const receivedTime = Date.parse(receivedAt);
    const reception = { ric, time: new Date(receivedTime).toISOString() };
    const pagerEvent: PagerEvent = {
      ...fields,
      content: normalizeContent(raw.content),
      receptions: [reception],
    };
    const day = pagerDay(reception.time);
    await this.users.ready();
    const now = Date.now();
    await this.db.runTransaction(async (transaction) => {
      const sourceRef = this.db.collection("pagerEvents").doc(sourceId);
      const existing = await transaction.get(sourceRef);
      if (existing.exists) {
        if (existing.get("deleted") === true) return;
        const stored = existing.data() as PagerEvent;
        if (
          pagerDay(stored.receptions[0]!.time) !== day ||
          !isEcho(stored.receptions, reception) ||
          stored.function !== pagerEvent.function ||
          stored.type !== pagerEvent.type ||
          // Previously stored events used spaces for line breaks.
          normalizeContent(stored.content, " ") !==
            normalizeContent(raw.content, " ")
        )
          throw new FirebaseInputError(
            `Source ID ${sourceId} has conflicting content`,
          );
        return;
      }

      const { index, events } = await this.readDay(transaction, day);
      const match = matchEvent(events, pagerEvent);
      if (match === "echo") return;
      // The echo window can straddle midnight. Only suppress a duplicate;
      // different units and later pages still group by local calendar day.
      for (const edge of [
        receivedTime - echoWindowMs,
        receivedTime + echoWindowMs,
      ]) {
        const adjacent = pagerDay(edge);
        if (adjacent === day) continue;
        const other = await this.readDay(transaction, adjacent);
        if (matchEvent(other.events, pagerEvent) === "echo") return;
      }
      const source = match?.doc;
      const receptions = match?.receptions ?? [];
      const eventId = source?.id ?? sourceId;

      const batch = notificationBatch(receptions, receivedTime);
      const fresh = receivedTime + notificationTtlMs > now;
      const pushSessionRef = this.db.collection("pushSessions").doc(eventId);
      const previousSession =
        fresh && source
          ? ((await transaction.get(pushSessionRef)).data() as
              | PushSession
              | undefined)
          : undefined;
      const infer = batch === "new" && pagerEvent.content.trim();
      const jobRef = this.db.collection("eventJobs").doc(eventId);
      const locating =
        infer &&
        source &&
        source.get("location") === undefined &&
        (await transaction.get(jobRef)).get("state") === "location";
      const unit = await transaction.get(
        this.db.collection("ricUnits").doc(String(ric)),
      );
      const namedReception = { ...reception, ...unitDetails(unit) };

      if (source) {
        transaction.update(source.ref, {
          receptions: [...receptions, namedReception].sort((a, b) =>
            a.time.localeCompare(b.time),
          ),
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        transaction.set(
          index.ref,
          { eventIds: FieldValue.arrayUnion(sourceId) },
          { merge: true },
        );
        transaction.create(sourceRef, {
          ...pagerEvent,
          receptions: [namedReception],
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      if (infer) {
        const expiresAt = receivedTime + SPIN_MATCHING_HORIZON;
        // Keep a first extraction in flight if a later paging session arrives.
        if (locating) transaction.update(jobRef, { expiresAt });
        else
          transaction.set(
            jobRef,
            eventJob(expiresAt, source?.get("spinEvent.id"), !source),
          );
      }

      if (!fresh) return;
      const session = nextPushSession(
        previousSession,
        batch,
        sourceId,
        receptions,
        namedReception,
      );
      if (!session) return;
      const expiresAt = session.start + notificationTtlMs;
      if (expiresAt <= now) return;
      // Give the first alert a head start when one upload includes several units.
      const nextAttempt =
        now + (session.revision > 1 ? notificationReplacementDelayMs : 0);
      const body = match?.content ?? pagerEvent.content;
      const region = regionOf(namedReception);
      const recipients = this.users.recipients(
        undefined,
        body,
        nextAttempt,
        region,
      );
      // Keep the window even if only a later unit has subscribers.
      transaction.set(pushSessionRef, session);
      queuePushJobs(this.db, transaction, {
        eventId,
        recipients,
        title: session.title,
        region,
        rowRegions: session.rowRegions,
        body,
        pagerSessionId: session.id,
        pagerRevision: session.revision,
        expiresAt,
        nextAttempt,
      });
    });
  }

  async deleteEvent(eventId: string) {
    if (!/^[A-Za-z0-9_-]+$/.test(eventId))
      throw new FirebaseInputError("Invalid event ID");
    await this.db.runTransaction(async (transaction) => {
      const [snapshot, pushes] = await Promise.all([
        transaction.get(this.db.collection("pagerEvents").doc(eventId)),
        transaction.get(
          this.db.collection("pushJobs").where("active", "==", true),
        ),
      ]);
      if (!snapshot.exists)
        throw new FirebaseInputError("Pager event is missing");
      if (snapshot.get("deleted") !== true) {
        const orphan = await orphanedSpinEvent(transaction, snapshot);
        if (orphan) transaction.delete(orphan);
        // Retain only the fields needed to identify echoes.
        const event = snapshot.data() as PagerEvent;
        transaction.set(snapshot.ref, {
          type: event.type,
          function: event.function,
          content: event.content,
          receptions: event.receptions.map(({ ric, time }) => ({ ric, time })),
          deleted: true,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      transaction.delete(this.db.collection("eventJobs").doc(eventId));
      transaction.delete(this.db.collection("pushSessions").doc(eventId));
      for (const push of pushes.docs)
        if (push.get("eventId") === eventId) transaction.delete(push.ref);
    });
  }

  async syncRicUnits(units: RicUnit[]) {
    const collection = this.db.collection("ricUnits");
    const existing = await collection.get();
    const ids = new Set(units.map((unit) => String(unit.ric)));
    const writer = this.db.bulkWriter();
    try {
      await Promise.all([
        ...units.map((unit) =>
          writer.set(collection.doc(String(unit.ric)), unit),
        ),
        ...existing.docs
          .filter((doc) => !ids.has(doc.id))
          .map((doc) => writer.delete(doc.ref)),
      ]);
    } finally {
      await writer.close();
    }
    return this.refreshEventUnitNames();
  }

  async refreshEventUnitNames() {
    const units = await this.db.collection("ricUnits").get();
    const details = new Map(
      units.docs.map((unit) => [unit.id, unitDetails(unit)]),
    );
    const pageSize = 100;
    const events = this.db
      .collection("pagerEvents")
      .orderBy(FieldPath.documentId())
      .limit(pageSize);
    let cursor: string | undefined;
    let updated = 0;
    do {
      const query = cursor ? events.startAfter(cursor) : events;
      const page = await this.db.runTransaction(async (transaction) => {
        const { docs } = await transaction.get(query);
        let changed = 0;
        for (const event of docs) {
          if (event.get("deleted") === true) continue;
          const receptions = event.get("receptions") as PagerReception[];
          let dirty = false;
          const named = receptions.map(({ unitName, region, ...reception }) => {
            const unit = details.get(String(reception.ric));
            dirty ||= unit?.unitName !== unitName || unit?.region !== region;
            return { ...reception, ...unit };
          });
          if (!dirty) continue;
          transaction.update(event.ref, {
            receptions: named,
            updatedAt: FieldValue.serverTimestamp(),
          });
          changed++;
        }
        return {
          changed,
          next: docs.length === pageSize ? docs.at(-1)?.id : undefined,
        };
      });
      updated += page.changed;
      cursor = page.next;
    } while (cursor);
    return updated;
  }
}

export class FirebaseWorker {
  private report = createErrorReporter("Firestore sync");
  private failures = 0;
  private running?: Promise<void>;
  private retry?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(
    private outbox: Outbox,
    private backend: FirebaseBackend,
  ) {}

  upload() {
    if (this.stopped || this.retry || this.running) return;
    this.running = this.drain()
      .catch((error) => {
        if (this.stopped) return;
        this.report(error instanceof Error ? error.message : String(error));
        const delay = Math.min(300_000, 15_000 * 2 ** this.failures++);
        this.retry = setTimeout(() => {
          this.retry = undefined;
          this.upload();
        }, delay);
      })
      .finally(() => {
        this.running = undefined;
      });
  }

  private async drain() {
    while (!this.stopped) {
      const pending = this.outbox.pending();
      if (!pending.length) return;
      for (const item of pending) {
        if (this.stopped) return;
        try {
          await this.backend.ingest(item.reception);
          this.outbox.acknowledge(item.name);
        } catch (error) {
          if (!(error instanceof FirebaseInputError)) throw error;
          this.outbox.retain(item.name, error);
        }
        this.failures = 0;
        this.report(null);
      }
    }
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    await this.running;
  }
}
