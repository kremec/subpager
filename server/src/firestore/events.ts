import { FieldValue, type Firestore } from "firebase-admin/firestore";

import {
  notificationDeadline,
  pagerNotification,
  SessionPosition,
  sessionPosition,
} from "@/notifications/pager-notification";
import { matchingDeadline, newEventJob } from "@/pager/event-job";
import { type DayEntry, echoWindowMs, pageMatcher } from "@/pager/page-matcher";
import { EventJobState } from "@/types/pager/event-job";
import type { PagerEvent, Reception } from "@/types/pager/page";
import { unitDetails } from "@/types/pager/ric-unit";

// One serial outbox. Even deletion markers retain these echo fields.
export function createIngest(db: Firestore) {
  let last: (PagerEvent & DayEntry & { day: string }) | undefined;
  let expiry: ReturnType<typeof setTimeout>;

  return async (page: Reception) => {
    const matcher = pageMatcher(page);
    if (
      last &&
      last.day === matcher.days[0] &&
      matcher.mayMatch(last) &&
      last.content === matcher.content &&
      matcher.findEvent([last]) === "echo"
    )
      return;

    // Only the final committed write can start a window. Echoes never renew it.
    clearTimeout(expiry);
    last = undefined;
    const result = await storePage(db, page, matcher);
    last = result?.witness;
    if (last)
      expiry = setTimeout(() => {
        last = undefined;
      }, echoWindowMs).unref();
    return result?.alert;
  };
}

function storePage(
  db: Firestore,
  page: Reception,
  matcher: ReturnType<typeof pageMatcher>,
) {
  const { receivedTime } = matcher;
  const events = db.collection("pagerEvents");
  const sourceRef = events.doc(page.sourceId);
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

    const entries: DayEntry[] = dayIndexes.flatMap(
      (index) => index.get("entries") ?? [],
    );
    const matches = entries.filter(matcher.mayMatch);
    const refs = matches.map(({ id }) => events.doc(id));
    const candidates = refs.length ? await tx.getAll(...refs) : [];
    const event = matcher.findEvent(
      candidates
        .filter((doc) => doc.exists)
        .map((doc) => ({ ...(doc.data() as PagerEvent), id: doc.id })),
    );
    if (event === "echo") return;
    const eventRef = event ? events.doc(event.id) : sourceRef;

    // Firestore requires all reads before the first write.
    const jobRef = db.collection("eventJobs").doc(eventRef.id);
    const sessionRef = db.collection("pushSessions").doc(eventRef.id);
    const previous = event?.receptions ?? [];
    const { position, closed } = sessionPosition(previous, receivedTime);
    // A previous session can only move the notification deadline earlier.
    const expired = notificationDeadline(receivedTime) <= Date.now();
    const metadataRefs = expired || closed ? [jobRef] : [jobRef, sessionRef];
    const [job, session] = event
      ? await tx.getAll(...metadataRefs, {
          fieldMask: ["state", "expiresAt", "start", "id"],
        })
      : [];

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
        id: sourceRef.id,
        ...matcher.entry,
      });
      tx.set(dayRefs[0]!, { entries }, { merge: true });
      tx.create(sourceRef, {
        type: page.type,
        function: page.function,
        content,
        ...update,
      });
    }

    const expiresAt = matchingDeadline(receivedTime);
    const locating = job?.get("state") === EventJobState.LOCATION;
    if (content && position === SessionPosition.NEW && !locating) {
      const state = event ? EventJobState.WAITING : EventJobState.LOCATION;
      tx.set(jobRef, newEventJob(expiresAt, event?.spinEvent?.id, state));
    } else if (job?.exists && expiresAt > job.get("expiresAt")) {
      // A later unit extends the matching window without interrupting extraction.
      tx.update(jobRef, { expiresAt, checkedRevision: FieldValue.delete() });
    }

    // A fuzzy append can have a different length from the indexed event.
    // Near midnight the entry may belong to the adjacent day.
    const indexed = event
      ? dayIndexes.length === 1 && matches.find(({ id }) => id === event.id)
      : sourceRef.id === page.sourceId && matcher.entry;
    // Unpaired surrogates don't round-trip through Firestore's UTF-8 encoding.
    const witness =
      indexed && content.isWellFormed()
        ? {
            day: dayRefs[0]!.id,
            key: indexed.key,
            length: indexed.length,
            id: eventRef.id,
            type: page.type,
            function: page.function,
            content,
            receptions: [{ ric: reception.ric, time: reception.time }],
          }
        : undefined;
    if (expired) return { witness };
    const alert = pagerNotification({
      eventId: eventRef.id,
      sourceId: page.sourceId,
      content,
      reception,
      receptions,
      position,
      previous: session?.exists
        ? { start: session.get("start"), id: session.get("id") }
        : undefined,
    });
    if (alert) tx.set(sessionRef, alert.session);
    return { witness, alert };
  });
}
