import { cert, initializeApp, type ServiceAccount } from "firebase-admin/app";
import {
  FieldPath,
  FieldValue,
  getFirestore,
  type DocumentSnapshot,
  type Transaction,
  type Firestore,
} from "firebase-admin/firestore";
import { regionOf, type Region } from "../../shared/message-filters";
import { dispatchRegion } from "./dispatch-region";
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
import { parseReception, type Outbox, type Reception } from "./outbox";
import { isObject, type Page } from "./radio/decoder";
import { pendingSpinJob, SPIN_MATCHING_HORIZON } from "./spin";
import {
  canGroupPages,
  echoWindowMs,
  isEcho,
  normalizeContent,
  pagerDay,
  withoutEchoes,
  type PagerReception,
} from "./pager-group";

export interface RicUnit {
  ric: number;
  unitName: string;
  region?: Region;
}
export interface CloudDevice {
  uid: string;
  approved: boolean;
  label?: string;
  expoPushToken?: string | null;
}
export interface FirebaseMessage extends Omit<Page, "ric" | "receivedAt"> {
  receptions: PagerReception[];
  location?: string | null;
  locationAddress?: string | null;
  spinEventId?: string;
  spinMatchStatus?: "provisional" | "confirmed";
}

function unitDetails(unit: DocumentSnapshot) {
  const name: unknown = unit.get("unitName");
  const unitName = typeof name === "string" ? name.trim() : undefined;
  const region = dispatchRegion(unitName, unit.get("region"));
  return { ...(unitName && { unitName }), ...(region && { region }) };
}

function matchEvent(events: DocumentSnapshot[], message: FirebaseMessage) {
  const matches = [];
  for (const doc of events) {
    const candidate = doc.data() as FirebaseMessage | undefined;
    if (!candidate || !canGroupPages(candidate, message)) continue;
    const receptions = withoutEchoes(candidate.receptions);
    // Deleted events still suppress echoes, but never gain new rows.
    if (isEcho(receptions, message.receptions[0]!)) return "echo";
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
    const days = this.db.collection("pagerDays");
    const messages = this.db.collection("messages");
    const index = await tx.get(days.doc(day));
    if (index.exists) {
      const ids = index.get("messageIds") as string[];
      const events = await tx.getAll(...ids.map((id) => messages.doc(id)));
      return { index, events };
    }

    // Only the first upload for a pre-index day needs to search old messages.
    const legacy = await tx.get(days.doc("legacy"));
    const events: DocumentSnapshot[] = [];
    if (legacy.exists && day > legacy.get("through")) return { index, events };
    let through = "";
    for (const doc of (await tx.get(messages)).docs) {
      const first = (
        doc.get("receptions") as PagerReception[] | undefined
      )?.[0];
      if (!first) continue;
      const date = pagerDay(first.time);
      if (date > through) through = date;
      if (date === day) events.push(doc);
    }
    return {
      index,
      events,
      legacyThrough: legacy.exists ? undefined : through,
    };
  }

  async ingest(inputs: Reception[], notify = true, now = Date.now()) {
    for (const input of inputs) {
      const raw = parseReception(input);
      if (!raw) throw new FirebaseInputError("Invalid pager reception");
      if (raw.type === "tone") continue;
      const { sourceId: messageId, ric, receivedAt, ...fields } = raw;
      const receivedTime = Date.parse(receivedAt);
      const reception = { ric, time: new Date(receivedTime).toISOString() };
      const message: FirebaseMessage = {
        ...fields,
        content: normalizeContent(raw.content),
        receptions: [reception],
      };
      const day = pagerDay(reception.time);
      if (notify) await this.users.ready();
      await this.db.runTransaction(async (transaction) => {
        const messages = this.db.collection("messages");
        const messageRef = messages.doc(messageId);
        const existing = await transaction.get(messageRef);
        if (existing.exists) {
          if (existing.get("deleted") === true) return;
          const stored = existing.data() as FirebaseMessage;
          if (
            pagerDay(stored.receptions[0]!.time) !== day ||
            !isEcho(withoutEchoes(stored.receptions), reception) ||
            stored.function !== message.function ||
            stored.type !== message.type ||
            normalizeContent(stored.content) !== message.content
          )
            throw new FirebaseInputError(
              `Source ID ${messageId} has conflicting content`,
            );
          return;
        }

        const { index, events, legacyThrough } = await this.readDay(
          transaction,
          day,
        );
        const match = matchEvent(events, message);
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
          if (matchEvent(other.events, message) === "echo") return;
        }
        const source = match?.doc;
        const receptions = match?.receptions ?? [];
        const eventId = source?.id ?? messageId;

        const batch = notificationBatch(receptions, receivedTime);
        const fresh = notify && receivedTime + notificationTtlMs > now;
        const pushSessionRef = this.db.collection("pushSessions").doc(eventId);
        const previousSession =
          fresh && source
            ? ((await transaction.get(pushSessionRef)).data() as
                | PushSession
                | undefined)
            : undefined;
        const infer = notify && batch === "new" && message.content.trim();
        const spinRef = this.db.collection("spinJobs").doc(eventId);
        const spinJob =
          infer && source ? await transaction.get(spinRef) : undefined;
        const unit = await transaction.get(
          this.db.collection("ricUnits").doc(String(ric)),
        );
        const namedReception = { ...reception, ...unitDetails(unit) };

        if (legacyThrough !== undefined)
          transaction.create(this.db.collection("pagerDays").doc("legacy"), {
            through: legacyThrough,
          });
        if (!index.exists || !source) {
          const messageIds = events.map((doc) => doc.id);
          if (!source) messageIds.push(messageId);
          transaction.set(index.ref, { messageIds });
        }
        if (source) {
          transaction.update(source.ref, {
            receptions: [...receptions, namedReception].sort((a, b) =>
              a.time.localeCompare(b.time),
            ),
            updatedAt: FieldValue.serverTimestamp(),
          });
        } else
          transaction.create(messageRef, {
            ...message,
            receptions: [namedReception],
            updatedAt: FieldValue.serverTimestamp(),
          });

        if (infer) {
          const expiresAt = receivedTime + SPIN_MATCHING_HORIZON;
          if (!source)
            transaction.create(
              this.db.collection("locationJobs").doc(eventId),
              {
                active: true,
                state: "pending",
                nextAttempt: now,
                failures: 0,
                leaseUntil: 0,
                messageId: eventId,
                content: message.content,
                attempts: 0,
              },
            );
          const reviewEventId = source?.get("spinEventId");
          // A later paging session can refresh its incident context; keep paid ready results.
          if (spinJob?.get("state") === "ready")
            transaction.update(spinRef, {
              active: true,
              expiresAt,
              reviewAfterPublish: true,
            });
          else
            transaction.set(spinRef, {
              ...pendingSpinJob(expiresAt, spinJob, now),
              ...(reviewEventId ? { reviewEventId } : {}),
            });
        }

        if (!fresh) return;
        const session = nextPushSession(
          previousSession,
          batch,
          messageId,
          receptions,
          namedReception,
        );
        if (!session) return;
        const expiresAt = session.start + notificationTtlMs;
        if (expiresAt <= now) return;
        // Give the first alert a head start when one upload includes several units.
        const nextAttempt =
          now + (session.revision > 1 ? notificationReplacementDelayMs : 0);
        const body = match?.content ?? message.content;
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
          messageId: eventId,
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
  }

  async deleteMessage(messageId: string) {
    if (!/^[A-Za-z0-9_-]+$/.test(messageId))
      throw new FirebaseInputError("Invalid message ID");
    await this.db.runTransaction(async (transaction) => {
      const [message, pushes] = await Promise.all([
        transaction.get(this.db.collection("messages").doc(messageId)),
        transaction.get(
          this.db.collection("pushJobs").where("active", "==", true),
        ),
      ]);
      if (!message.exists) throw new FirebaseInputError("Message is missing");
      if (message.get("deleted") !== true) {
        const receptions = message.get("receptions") as
          | PagerReception[]
          | undefined;
        // Keep RIC and time for deduplication, but omit names from deletion markers.
        transaction.update(message.ref, {
          ...(receptions?.some(
            (reception) =>
              reception.unitName !== undefined ||
              reception.region !== undefined,
          )
            ? {
                receptions: receptions.map(({ ric, time }) => ({ ric, time })),
              }
            : {}),
          deleted: true,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      transaction.delete(this.db.collection("locationJobs").doc(messageId));
      transaction.delete(this.db.collection("spinJobs").doc(messageId));
      transaction.delete(this.db.collection("pushSessions").doc(messageId));
      for (const push of pushes.docs)
        if (push.get("messageId") === messageId) transaction.delete(push.ref);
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
    const messages = this.db
      .collection("messages")
      .orderBy(FieldPath.documentId())
      .limit(pageSize);
    let cursor: string | undefined;
    let updated = 0;
    do {
      const query = cursor ? messages.startAfter(cursor) : messages;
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

  async setMember(uid: string, approved: boolean, label?: string) {
    const name = label?.trim();
    await this.db
      .collection("users")
      .doc(uid)
      .set({ approved, ...(name ? { label: name } : {}) }, { merge: true });
  }

  async devices(): Promise<CloudDevice[]> {
    const users = await this.db.collection("users").get();
    return users.docs.map((doc) => ({
      uid: doc.id,
      approved: doc.get("approved") === true,
      label: doc.get("label") as string | undefined,
      expoPushToken: (doc.get("expoPushToken") as string | null) ?? null,
    }));
  }
}

export class FirebaseWorker {
  lastError: string | null = null;
  private retryAt = 0;
  private failures = 0;
  private running: Promise<void> | undefined;

  constructor(
    private outbox: Outbox,
    private backend: Pick<FirebaseBackend, "ingest">,
  ) {}

  tick(now = Date.now()): Promise<void> {
    if (this.running) return this.running;
    if (now < this.retryAt) return Promise.resolve();
    this.running = this.upload(now).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async upload(now: number) {
    const startedAt = Date.now();
    try {
      const pending = this.outbox.pending();
      if (!pending.length) return;
      for (const item of pending) {
        try {
          await this.backend.ingest([item.reception]);
          this.outbox.acknowledge(item.name);
        } catch (error) {
          if (!(error instanceof FirebaseInputError)) throw error;
          this.outbox.retain(item.name, error);
        }
      }
      this.lastError = null;
      this.failures = 0;
      this.retryAt = 0;
    } catch (error) {
      this.lastError =
        error instanceof Error ? error.message : "Firebase upload failed";
      this.failures++;
      this.retryAt =
        now +
        Math.max(0, Date.now() - startedAt) +
        Math.min(300_000, 15_000 * 2 ** (this.failures - 1));
    }
  }
}
