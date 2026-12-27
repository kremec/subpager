import {
  FieldValue,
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
import type { PushSession } from "@/types/notifications/push-notification";
import { SessionPosition, type EventChange } from "@/types/pager/event-change";
import { EventJobState } from "@/types/pager/event-job";
import { PageType, type PagerEvent, type Reception } from "@/types/pager/page";
import { unitDetails } from "@/types/pager/ric-unit";
import type { PagerReception } from "@shared/events";

export class FirebaseInputError extends Error {}

export async function ingest(db: Firestore, page: Reception) {
  if (page.type === PageType.TONE) return;

  const now = Date.now();
  const matcher = pageMatcher(page);
  const { receivedTime, key } = matcher;
  const canNotify = receivedTime + notificationTtlMs > now;

  return db.runTransaction(async (tx) => {
    const target = await prepareReception(db, tx, page, matcher);
    if (!target) return;

    // Firestore requires all reads before the first write.
    const { event, change, dayIndex } = target;
    const jobRef = db.collection("eventJobs").doc(event.id);
    const sessionRef = db.collection("pushSessions").doc(event.id);
    const [job, session] = event.exists
      ? await tx.getAll(jobRef, ...(canNotify ? [sessionRef] : []))
      : [];

    const { receptions, content } = change;
    const update = { receptions, updatedAt: FieldValue.serverTimestamp() };
    if (event.exists) tx.update(event.ref, update);
    else {
      const entries = FieldValue.arrayUnion({ id: event.id, key });
      tx.set(dayIndex, { entries }, { merge: true });
      tx.create(event.ref, {
        type: page.type,
        function: page.function,
        content,
        ...update,
      });
    }

    const expiresAt = matchingDeadline(receivedTime);
    const startsSession = change.sessionPosition === SessionPosition.NEW;
    const locating = job?.get("state") === EventJobState.LOCATION;
    if (content && startsSession && !locating) {
      const state = event.exists
        ? EventJobState.WAITING
        : EventJobState.LOCATION;
      tx.set(jobRef, newEventJob(expiresAt, event.get("spinEvent.id"), state));
    } else if (job?.exists && expiresAt > job.get("expiresAt")) {
      // A later unit extends the matching window without interrupting extraction.
      tx.update(jobRef, { expiresAt, checkedRevision: FieldValue.delete() });
    }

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
async function prepareReception(
  db: Firestore,
  tx: Transaction,
  page: Reception,
  matcher: PageMatcher,
) {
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
  const event = matches[0]?.event ?? source;
  const previous: PagerReception[] = event.get("receptions") ?? [];
  const { receivedTime } = matcher;
  const reception = {
    ric: page.ric,
    time: new Date(receivedTime).toISOString(),
    ...unitDetails.safeParse(unit.data()).data,
  };
  const change: EventChange = {
    eventId: event.id,
    content: event.get("content") ?? matcher.content,
    receivedTime,
    sessionPosition: sessionPosition(previous, receivedTime),
    reception,
    receptions: [...previous, reception].sort((a, b) =>
      a.time.localeCompare(b.time),
    ),
  };
  return { event, change, dayIndex: index.ref };
}
