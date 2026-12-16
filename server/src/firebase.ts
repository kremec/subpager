import { EventJobState } from "@/types/event-job";
import type { PagerReception } from "@shared/events";
import { cert, initializeApp, type ServiceAccount } from "firebase-admin/app";
import {
  FieldValue,
  getFirestore,
  type DocumentSnapshot,
  type Transaction,
  type Firestore,
} from "firebase-admin/firestore";
import { JobQueue } from "@/types/job-queue";
import { dispatchRegion } from "@/dispatch-region";
import { FirestoreUsers } from "@/users";
import type { Config } from "@/types/config";
import {
  notificationBatch,
  queuePagerAlert,
  notificationTtlMs,
} from "@/notifications/pager-notification";
import type { PushSession } from "@/types/push-session";
import { NotificationBatch } from "@/types/pager-alert";
import type { Reception } from "@/types/reception";
import { isObject } from "@/validation";
import { PageType } from "@/types/page";
import type { PagerEvent } from "@/types/pager-event";
import { eventJob, SPIN_MATCHING_HORIZON } from "@/spin";
import {
  canGroupPages,
  echoWindowMs,
  isEcho,
  normalizeContent,
  pageKey,
  pagerDay,
} from "@/pager-group";

export function unitDetails(unit: DocumentSnapshot) {
  const name: unknown = unit.get("unitName");
  const unitName = typeof name === "string" ? name.trim() : undefined;
  const region = dispatchRegion(unitName, unit.get("region"));
  return { ...(unitName && { unitName }), ...(region && { region }) };
}

function matchEvent(
  events: DocumentSnapshot[],
  page: Reception,
  reception: PagerReception,
) {
  const matches = [];
  for (const doc of events) {
    const candidate = doc.data() as PagerEvent | undefined;
    if (!candidate || !canGroupPages(candidate, page)) continue;
    const { receptions } = candidate;
    // Deleted events still suppress echoes, but never gain new rows.
    if (isEcho(receptions, reception)) return "echo";
    if (doc.get("deleted") !== true) matches.push({ doc, receptions });
  }
  return matches.sort(
    (a, b) =>
      a.receptions[0]!.time.localeCompare(b.receptions[0]!.time) ||
      a.doc.id.localeCompare(b.doc.id),
  )[0]?.doc;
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

  private async findEvent(tx: Transaction, page: Reception) {
    const { sourceId, ric, receivedAt } = page;
    const receivedTime = Date.parse(receivedAt);
    const reception = { ric, time: new Date(receivedTime).toISOString() };
    const day = pagerDay(receivedTime);
    const events = this.db.collection("pagerEvents");
    const days = this.db.collection("pagerDays");
    const [existing, unit, index] = (await tx.getAll(
      events.doc(sourceId),
      this.db.collection("ricUnits").doc(String(ric)),
      days.doc(day),
    )) as [DocumentSnapshot, DocumentSnapshot, DocumentSnapshot];
    if (existing.exists) {
      if (existing.get("deleted") === true) return;
      const stored = existing.data() as PagerEvent;
      if (
        pagerDay(stored.receptions[0]!.time) !== day ||
        !isEcho(stored.receptions, reception) ||
        stored.function !== page.function ||
        stored.type !== page.type ||
        normalizeContent(stored.content, " ") !==
          normalizeContent(page.content, " ")
      )
        throw new FirebaseInputError(
          `Source ID ${sourceId} has conflicting content`,
        );
      return;
    }

    const key = pageKey(page);
    const candidates = async (doc: DocumentSnapshot) => {
      const entries: { id: string; key: string }[] = doc.get("entries") ?? [];
      const refs = entries
        .filter((entry) => entry.key === key)
        .map(({ id }) => events.doc(id));
      return refs.length
        ? matchEvent(await tx.getAll(...refs), page, reception)
        : undefined;
    };
    const match = await candidates(index);
    if (match === "echo") return;
    // Adjacent days can suppress an echo but never join the current event.
    for (const edge of [
      receivedTime - echoWindowMs,
      receivedTime + echoWindowMs,
    ]) {
      const adjacent = pagerDay(edge);
      if (
        adjacent !== day &&
        (await candidates(await tx.get(days.doc(adjacent)))) === "echo"
      )
        return;
    }
    return {
      key,
      index,
      event: match ?? existing,
      reception: { ...reception, ...unitDetails(unit) },
      receivedTime,
    };
  }

  async ingest(page: Reception) {
    if (page.type === PageType.TONE) return;
    const content = normalizeContent(page.content);
    await this.users.ready();
    const now = Date.now();
    await this.db.runTransaction(async (transaction) => {
      const target = await this.findEvent(transaction, page);
      if (!target) return;
      const { key, index, event, reception, receivedTime } = target;
      const eventId = event.id;
      const receptions: PagerReception[] = event.get("receptions") ?? [];
      const batch = notificationBatch(receptions, receivedTime);
      const fresh = receivedTime + notificationTtlMs > now;
      const pushSessionRef = this.db.collection("pushSessions").doc(eventId);
      const jobRef = this.db.collection(JobQueue.EVENT).doc(eventId);
      const [job, sessionDoc] = event.exists
        ? await transaction.getAll(jobRef, ...(fresh ? [pushSessionRef] : []))
        : [];

      // Keep the matching window anchored to the latest unit, even if an
      // earlier reception arrived late. Preserve any location work in flight.
      const matchUntil = receivedTime + SPIN_MATCHING_HORIZON;
      if (
        content &&
        batch === NotificationBatch.NEW &&
        job?.get("state") !== EventJobState.LOCATION
      )
        transaction.set(
          jobRef,
          eventJob(
            matchUntil,
            event.get("spinEvent.id"),
            event.exists ? EventJobState.WAITING : EventJobState.LOCATION,
          ),
        );
      else if (job?.exists && matchUntil > job.get("expiresAt"))
        transaction.update(jobRef, {
          expiresAt: matchUntil,
          checkedRevision: FieldValue.delete(),
        });

      const update = {
        receptions: [...receptions, reception].sort((a, b) =>
          a.time.localeCompare(b.time),
        ),
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (event.exists) transaction.update(event.ref, update);
      else {
        transaction.set(
          index.ref,
          { entries: FieldValue.arrayUnion({ id: eventId, key }) },
          { merge: true },
        );
        transaction.create(event.ref, {
          type: page.type,
          function: page.function,
          content,
          ...update,
        });
      }

      if (!fresh) return;
      queuePagerAlert(transaction, this.users, pushSessionRef, {
        previous: sessionDoc?.data() as PushSession | undefined,
        batch,
        sourceId: page.sourceId,
        receptions: update.receptions,
        reception,
        body: event.get("content") ?? content,
        now,
      });
    });
  }
}
