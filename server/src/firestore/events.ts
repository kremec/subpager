import {
  FieldValue,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import { notificationBatch } from "@/notifications/pager-notification";
import type { PagerReception } from "@shared/events";
import type { EventTarget } from "@/types/pager/event-target";
import type { PagerEvent, Reception } from "@/types/pager/page";
import { unitDetails } from "@/types/pager/ric-unit";
import {
  canGroupPages,
  echoWindowMs,
  isEcho,
  normalizeContent,
  pageKey,
  pagerDay,
} from "@/pager/group";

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

export async function findEvent(
  db: Firestore,
  tx: Transaction,
  page: Reception,
) {
  const { sourceId, ric, receivedAt } = page;
  const receivedTime = Date.parse(receivedAt);
  const reception = { ric, time: new Date(receivedTime).toISOString() };
  const day = pagerDay(receivedTime);
  const events = db.collection("pagerEvents");
  const days = db.collection("pagerDays");
  const [existing, unit, index] = (await tx.getAll(
    events.doc(sourceId),
    db.collection("ricUnits").doc(String(ric)),
    days.doc(day),
  )) as [DocumentSnapshot, DocumentSnapshot, DocumentSnapshot];
  if (existing.exists) return checkReplay(existing, page, reception, day);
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
  const event = match ?? existing;
  const previous: PagerReception[] = event.get("receptions") ?? [];
  const row = { ...reception, ...unitDetails.safeParse(unit.data()).data };
  return {
    index: index.ref,
    key,
    event,
    receivedTime,
    reception: row,
    batch: notificationBatch(previous, receivedTime),
    content: event.get("content") ?? normalizeContent(page.content),
    receptions: [...previous, row].sort((a, b) => a.time.localeCompare(b.time)),
  };
}

export function saveEvent(
  tx: Transaction,
  target: EventTarget,
  page: Reception,
) {
  const { event, key, index, content, receptions } = target;
  const update = { receptions, updatedAt: FieldValue.serverTimestamp() };
  if (event.exists) {
    tx.update(event.ref, update);
    return;
  }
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
