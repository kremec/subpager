import {
  FieldValue,
  type Firestore,
  GrpcStatus,
} from "firebase-admin/firestore";

import {
  notificationDeadline,
  pagerNotification,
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
  const transaction = db.runTransaction(async (tx) => {
    const [unit, ...dayIndexes] = await tx.getAll(unitRef, ...dayRefs);
    const entries: DayEntry[] = dayIndexes.flatMap(
      (index) => index.get("entries") ?? [],
    );
    const refs = entries
      .filter(matcher.mayMatch)
      .map(({ id }) => events.doc(id));
    const candidates = refs.length ? await tx.getAll(...refs) : [];
    if (candidates.some((doc) => doc.exists && doc.id === page.sourceId))
      return;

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
    const [source, job, session] = event
      ? await tx.getAll(sourceRef, ...metadataRefs, {
          fieldMask: ["state", "expiresAt", "start", "id"],
        })
      : [];
    // A replay can match another event if the day index has changed.
    if (source?.exists) return;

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

    if (expired) return;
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
    return alert;
  });

  // create() rejects replays missed by the index. Confirm the source
  // exists before letting the outbox discard the file.
  return transaction.catch(async (error: unknown) => {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === GrpcStatus.ALREADY_EXISTS &&
      (await sourceRef.get()).exists
    ) {
      return;
    }
    throw error;
  });
}
