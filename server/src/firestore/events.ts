import {
  FieldValue,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";

import {
  pagerNotification,
  sessionPosition,
} from "@/notifications/pager-notification";
import { matchingDeadline, newEventJob } from "@/pager/event-job";
import { pageMatcher, type PageMatcher } from "@/pager/page-matcher";
import type { PushSession } from "@/types/notifications/push-notification";
import { SessionPosition } from "@/types/pager/event-change";
import { EventJobState } from "@/types/pager/event-job";
import type { PagerEvent, Reception } from "@/types/pager/page";
import { unitDetails } from "@/types/pager/ric-unit";

export function ingest(db: Firestore, page: Reception) {
  const matcher = pageMatcher(page);
  const { receivedTime } = matcher;
  const sourceRef = db.collection("pagerEvents").doc(page.sourceId);
  const unitRef = db.collection("ricUnits").doc(String(page.ric));
  const days = db.collection("pagerDays");
  const dayRefs = matcher.days.map((day) => days.doc(day));

  // A transaction can retry. Only the caller sends the committed alert.
  return db.runTransaction(async (tx) => {
    const [source, unit, ...dayIndexes] = await tx.getAll(
      sourceRef,
      unitRef,
      ...dayRefs,
    );
    // A crash can repeat an upload that Firestore already has.
    if (source!.exists) return;

    const matches = await matchingEvents(db, tx, dayIndexes, matcher);
    // Deleted events and adjacent dates suppress echoes but cannot gain rows.
    if (matches.some(matcher.isEcho)) return;
    // The earliest matching event owns the canonical text for the day.
    const [event] = matches
      .filter((match) => !match.deleted && matcher.isToday(match))
      .sort((a, b) =>
        a.receptions[0]!.time.localeCompare(b.receptions[0]!.time),
      );
    const eventRef = event?.ref ?? sourceRef;

    // Firestore requires all reads before the first write.
    const jobRef = db.collection("eventJobs").doc(eventRef.id);
    const sessionRef = db.collection("pushSessions").doc(eventRef.id);
    const [job, session] = event ? await tx.getAll(jobRef, sessionRef) : [];

    const previous = event?.receptions ?? [];
    const content = event?.content ?? matcher.content;
    const reception = {
      ric: page.ric,
      time: page.receivedAt,
      ...unitDetails.safeParse(unit!.data()).data,
    };
    const receptions = [...previous, reception].sort((a, b) =>
      a.time.localeCompare(b.time),
    );
    const update = { receptions, updatedAt: FieldValue.serverTimestamp() };
    if (event) tx.update(eventRef, update);
    else {
      const entries = FieldValue.arrayUnion({
        id: eventRef.id,
        key: matcher.key,
      });
      tx.set(dayRefs[0]!, { entries }, { merge: true });
      const { type, function: pageFunction } = page;
      tx.create(eventRef, {
        type,
        function: pageFunction,
        content,
        ...update,
      });
    }

    const position = sessionPosition(previous, receivedTime);
    const expiresAt = matchingDeadline(receivedTime);
    const startsSession = position === SessionPosition.NEW;
    const locating = job?.get("state") === EventJobState.LOCATION;
    if (content && startsSession && !locating) {
      const state = event ? EventJobState.WAITING : EventJobState.LOCATION;
      tx.set(jobRef, newEventJob(expiresAt, event?.spinEvent?.id, state));
    } else if (job?.exists && expiresAt > job.get("expiresAt")) {
      // A later unit extends the matching window without interrupting extraction.
      tx.update(jobRef, { expiresAt, checkedRevision: FieldValue.delete() });
    }

    const change = {
      eventId: eventRef.id,
      content,
      receivedTime,
      sessionPosition: position,
      reception,
      receptions,
    };
    const alert = pagerNotification(
      change,
      page.sourceId,
      Date.now(),
      session?.data() as PushSession | undefined,
    );
    if (alert) tx.set(sessionRef, alert.session);
    return alert;
  });
}

async function matchingEvents(
  db: Firestore,
  tx: Transaction,
  dayIndexes: DocumentSnapshot[],
  matcher: PageMatcher,
) {
  const refs = dayIndexes
    .flatMap(
      (index): { id: string; key: string }[] => index.get("entries") ?? [],
    )
    .filter(({ key }) => key === matcher.key)
    .map(({ id }) => db.collection("pagerEvents").doc(id));
  if (!refs.length) return [];
  const events = await tx.getAll(...refs);
  return events
    .filter((event) => event.exists)
    .map((event) => ({ ...(event.data() as PagerEvent), ref: event.ref }))
    .filter(matcher.matches);
}
