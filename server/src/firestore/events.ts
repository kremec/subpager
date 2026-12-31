import { FieldValue, type Firestore } from "firebase-admin/firestore";

import {
  notificationDeadline,
  pagerNotification,
  sessionDeadline,
  SessionPosition,
  sessionPosition,
} from "@/notifications/pager-notification";
import { matchingDeadline, newEventJob } from "@/pager/event-job";
import { type DayEntry, pageMatcher } from "@/pager/page-matcher";
import { EventJobState } from "@/types/pager/event-job";
import type { PagerEvent, Reception } from "@/types/pager/page";
import { unitDetails } from "@/types/pager/ric-unit";

export function ingest(db: Firestore, page: Reception) {
  const matcher = pageMatcher(page);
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
    const refs = entries
      .filter(matcher.mayMatch)
      .map(({ id }) => events.doc(id));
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
          fieldMask: ["state", "expiresAt", "initialDispatch", "start", "id"],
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

    const latest = Date.parse(receptions.at(-1)!.time);
    const expiresAt = matchingDeadline(latest);
    const locating = job?.get("state") === EventJobState.LOCATION;
    // An offline receiver can reveal an earlier session without moving the
    // latest dispatch. Keep extraction, but discard a stale narrow review.
    const repeated = latest > sessionDeadline(Date.parse(receptions[0]!.time));
    if (locating && repeated) {
      tx.update(jobRef, { expiresAt, initialDispatch: false });
    } else if (
      content &&
      !locating &&
      (position === SessionPosition.NEW ||
        (repeated && job?.get("initialDispatch")))
    ) {
      const state = event ? EventJobState.WAITING : EventJobState.LOCATION;
      tx.set(jobRef, newEventJob(expiresAt, event?.spinEvent?.id, state));
    } else if (job?.exists && expiresAt > job.get("expiresAt")) {
      // A later unit extends the matching window without interrupting extraction.
      tx.update(jobRef, { expiresAt, checkedRevision: FieldValue.delete() });
    }

    if (expired) return;
    const result = pagerNotification({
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
    if (!result) return;

    // Keep corrections for queued alerts even when another receiver replaces the session.
    const next = "session" in result ? result.session : result;
    tx.set(sessionRef, next, { merge: true });
    if ("session" in result) return result;
  });
}
