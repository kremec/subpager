import {
  FieldValue,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import {
  notificationBatch,
  notificationTtlMs,
  pagerNotification,
} from "@/notifications/pager-notification";
import type { PagerReception } from "@shared/events";
import {
  NotificationBatch,
  type EventTarget,
} from "@/types/pager/event-target";
import { PageType, type PagerEvent, type Reception } from "@/types/pager/page";
import { unitDetails } from "@/types/pager/ric-unit";
import {
  pageMatcher,
  echoWindowMs,
  isEcho,
  normalizeContent,
  pagerDay,
} from "@/pager/group";
import { EventJobState } from "@/types/pager/event-job";
import type { PushSession } from "@/types/notifications/push-session";
import { eventJob, SPIN_MATCHING_HORIZON } from "@/spin";

function matchEvent(
  events: DocumentSnapshot[],
  page: ReturnType<typeof pageMatcher>,
  reception: PagerReception,
) {
  const matches = [];
  for (const doc of events) {
    const candidate = doc.data() as PagerEvent | undefined;
    if (!candidate || !page.matches(candidate)) continue;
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

function checkReplay(
  existing: DocumentSnapshot,
  page: Reception,
  reception: PagerReception,
  day: string,
) {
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
      `Source ID ${page.sourceId} has conflicting content`,
    );
}

async function findTarget(db: Firestore, tx: Transaction, page: Reception) {
  const { sourceId, ric, receivedAt } = page;
  const receivedTime = Date.parse(receivedAt);
  const reception = { ric, time: new Date(receivedTime).toISOString() };
  const day = pagerDay(receivedTime);
  const events = db.collection("pagerEvents");
  const days = db.collection("pagerDays");
  const body = pageMatcher(page);

  const [existing, unit, index] = (await tx.getAll(
    events.doc(sourceId),
    db.collection("ricUnits").doc(String(ric)),
    days.doc(day),
  )) as [DocumentSnapshot, DocumentSnapshot, DocumentSnapshot];
  if (existing.exists) return checkReplay(existing, page, reception, day);

  const candidates = async (doc: DocumentSnapshot) => {
    const entries: { id: string; key: string }[] = doc.get("entries") ?? [];
    const refs = entries
      .filter((entry) => entry.key === body.key)
      .map(({ id }) => events.doc(id));
    return refs.length
      ? matchEvent(await tx.getAll(...refs), body, reception)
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

  const event = match ?? existing;
  const previous: PagerReception[] = event.get("receptions") ?? [];
  const row = { ...reception, ...unitDetails.safeParse(unit.data()).data };
  const content: string =
    event.get("content") ?? normalizeContent(page.content);
  const batch = notificationBatch(previous, receivedTime);
  const receptions = [...previous, row].sort((a, b) =>
    a.time.localeCompare(b.time),
  );
  return {
    index: index.ref,
    key: body.key,
    event,
    content,
    receivedTime,
    reception: row,
    receptions,
    batch,
  } satisfies EventTarget;
}

// Keep all reads ahead of writes. Only the committed transaction returns an alert.
export async function ingest(db: Firestore, page: Reception) {
  if (page.type === PageType.TONE) return;
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const target = await findTarget(db, tx, page);
    if (!target) return;
    const { index, key, event, receivedTime, content, batch, receptions } =
      target;
    const fresh = receivedTime + notificationTtlMs > now;
    const push = db.collection("pushSessions").doc(event.id);
    const jobs = db.collection("eventJobs").doc(event.id);
    const [job, session] = event.exists
      ? await tx.getAll(jobs, ...(fresh ? [push] : []))
      : [];

    const update = { receptions, updatedAt: FieldValue.serverTimestamp() };
    if (event.exists) tx.update(event.ref, update);
    else {
      tx.set(
        index,
        { entries: FieldValue.arrayUnion({ id: event.id, key }) },
        { merge: true },
      );
      tx.create(event.ref, {
        type: page.type,
        function: page.function,
        content,
        ...update,
      });
    }

    const expiresAt = receivedTime + SPIN_MATCHING_HORIZON;
    if (
      content &&
      batch === NotificationBatch.NEW &&
      job?.get("state") !== EventJobState.LOCATION
    ) {
      const state = event.exists
        ? EventJobState.WAITING
        : EventJobState.LOCATION;
      tx.set(jobs, eventJob(expiresAt, event.get("spinEvent.id"), state));
    } else if (job?.exists && expiresAt > job.get("expiresAt")) {
      // A later unit extends the matching window without interrupting extraction.
      tx.update(jobs, { expiresAt, checkedRevision: FieldValue.delete() });
    }

    if (!fresh) return;
    const alert = pagerNotification(
      target,
      page.sourceId,
      now,
      session?.data() as PushSession | undefined,
    );
    if (alert) tx.set(push, alert.session);
    return alert;
  });
}
