import {
  FieldValue,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";

import {
  notificationTtlMs,
  pagerNotification,
  sessionPosition,
} from "@/notifications/pager-notification";
import { matchingDeadline, newEventJob } from "@/pager/event-job";
import { pageMatcher, type PageMatcher } from "@/pager/page-matcher";
import type { PushSession } from "@/types/notifications/push-session";
import { SessionPosition, type EventChange } from "@/types/pager/event-change";
import { EventJobState } from "@/types/pager/event-job";
import { PageType, type PagerEvent, type Reception } from "@/types/pager/page";
import { unitDetails } from "@/types/pager/ric-unit";
import type { PagerReception } from "@shared/events";

export class FirebaseInputError extends Error {}

interface EventDocuments {
  event: DocumentSnapshot;
  unit: DocumentSnapshot;
  dayIndex: DocumentReference;
  key: string;
}

export async function ingest(db: Firestore, page: Reception) {
  if (page.type === PageType.TONE) return;

  const now = Date.now();
  const matcher = pageMatcher(page);
  const canNotify = matcher.receivedTime + notificationTtlMs > now;

  return db.runTransaction(async (tx) => {
    const target = await findTarget(db, tx, page, matcher);
    if (!target) return;

    // Firestore requires all reads before the first write.
    const { event } = target;
    const jobRef = db.collection("eventJobs").doc(event.id);
    const sessionRef = db.collection("pushSessions").doc(event.id);
    const [job, session] = event.exists
      ? await tx.getAll(jobRef, ...(canNotify ? [sessionRef] : []))
      : [];

    const change = buildEventChange(target, page, matcher);
    saveEvent(tx, target, change, page);
    updateMatchingJob(tx, event, change, jobRef, job);

    // A transaction can retry. Only the caller sends the committed alert.
    if (!canNotify) return;
    const previous = session?.data() as PushSession | undefined;
    const alert = pagerNotification(change, page.sourceId, now, previous);
    if (alert) tx.set(sessionRef, alert.session);
    return alert;
  });
}

// Choose an existing event or the incoming source ID for a new one.
// Replays and echoes need no writes, even when a transaction retries.
async function findTarget(
  db: Firestore,
  tx: Transaction,
  page: Reception,
  matcher: PageMatcher,
): Promise<EventDocuments | undefined> {
  const events = db.collection("pagerEvents");
  const days = db.collection("pagerDays");
  const [source, unit, index] = (await tx.getAll(
    events.doc(page.sourceId),
    db.collection("ricUnits").doc(String(page.ric)),
    days.doc(matcher.day),
  )) as [DocumentSnapshot, DocumentSnapshot, DocumentSnapshot];

  if (source.exists) {
    if (source.get("deleted") === true) return;
    if (matcher.isReplay(source.data() as PagerEvent)) return;
    throw new FirebaseInputError(
      `Source ID ${page.sourceId} has conflicting content`,
    );
  }

  const matches = [];
  for (const day of matcher.days) {
    const dayIndex = day === matcher.day ? index : await tx.get(days.doc(day));
    const entries: { id: string; key: string }[] =
      dayIndex.get("entries") ?? [];
    const refs = entries
      .filter(({ key }) => key === matcher.key)
      .map(({ id }) => events.doc(id));
    if (!refs.length) continue;

    for (const event of await tx.getAll(...refs)) {
      const candidate = event.data() as PagerEvent | undefined;
      if (!candidate || !matcher.matches(candidate)) continue;
      // Deleted events and adjacent dates suppress echoes but cannot gain rows.
      if (matcher.isEcho(candidate)) return;
      if (day !== matcher.day || event.get("deleted") === true) continue;
      matches.push({ event, firstTime: candidate.receptions[0]!.time });
    }
  }

  // The earliest matching event owns the canonical text for the day.
  matches.sort(
    (a, b) =>
      a.firstTime.localeCompare(b.firstTime) ||
      a.event.id.localeCompare(b.event.id),
  );
  return {
    event: matches[0]?.event ?? source,
    unit,
    dayIndex: index.ref,
    key: matcher.key,
  };
}

function buildEventChange(
  target: EventDocuments,
  page: Reception,
  matcher: PageMatcher,
): EventChange {
  const { event, unit } = target;
  const previous: PagerReception[] = event.get("receptions") ?? [];
  const { receivedTime } = matcher;
  const reception = {
    ric: page.ric,
    time: new Date(receivedTime).toISOString(),
    ...unitDetails.safeParse(unit.data()).data,
  };
  return {
    eventId: event.id,
    content: event.get("content") ?? matcher.content,
    receivedTime,
    sessionPosition: sessionPosition(previous, receivedTime),
    reception,
    receptions: [...previous, reception].sort((a, b) =>
      a.time.localeCompare(b.time),
    ),
  };
}

function saveEvent(
  tx: Transaction,
  target: EventDocuments,
  change: EventChange,
  page: Reception,
) {
  const { event, dayIndex, key } = target;
  const { content, receptions } = change;
  const update = { receptions, updatedAt: FieldValue.serverTimestamp() };
  if (event.exists) {
    tx.update(event.ref, update);
    return;
  }

  tx.set(
    dayIndex,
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

function updateMatchingJob(
  tx: Transaction,
  event: DocumentSnapshot,
  change: EventChange,
  jobRef: DocumentReference,
  job: DocumentSnapshot | undefined,
) {
  const expiresAt = matchingDeadline(change.receivedTime);
  const startsSession = change.sessionPosition === SessionPosition.NEW;
  const locating = job?.get("state") === EventJobState.LOCATION;
  if (change.content && startsSession && !locating) {
    const state = event.exists ? EventJobState.WAITING : EventJobState.LOCATION;
    tx.set(jobRef, newEventJob(expiresAt, event.get("spinEvent.id"), state));
    return;
  }

  // A later unit extends the matching window without interrupting extraction.
  if (job?.exists && expiresAt > job.get("expiresAt"))
    tx.update(jobRef, { expiresAt, checkedRevision: FieldValue.delete() });
}
