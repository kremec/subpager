import { FieldValue, type Firestore } from "firebase-admin/firestore";

import {
  pagerNotification,
  sessionDeadline,
  SessionPosition,
  sessionPosition,
} from "@/notifications/pager-notification";
import { matchingDeadline, newEventJob } from "@/pager/event-job";
import { pageMatcher } from "@/pager/page-matcher";
import { EventJobState } from "@/types/pager/event-job";
import type { PagerEvent, Reception } from "@/types/pager/page";
import { unitDetails } from "@/types/pager/ric-unit";

export function ingest(db: Firestore, page: Reception) {
  const matcher = pageMatcher(page);
  const { receivedTime } = matcher;
  const events = db.collection("pagerEvents");
  const refs = matcher.ids.map((id) => events.doc(id));
  const unitRef = db.collection("ricUnits").doc(String(page.ric));

  // A transaction can retry. Only the caller sends the committed alert.
  return db.runTransaction(async (tx) => {
    const [unit, ...matches] = await tx.getAll(unitRef, ...refs);
    // A deleted event still suppresses echoes. A genuine later dispatch gets
    // a fresh ID so that offline phones can still observe the deletion.
    for (const [i, first] of matches.entries()) {
      let doc = first;
      let generation = 0;
      while (doc.exists) {
        if (doc.get("receptions").some(matcher.isEcho)) return;
        if (!doc.get("deleted")) break;
        doc = await tx.get(events.doc(`${first.id}-${++generation}`));
      }
      matches[i] = doc;
    }

    // Adjacent dates can suppress echoes, never gain receptions.
    const eventRef = matches[0]!.ref;
    const event = matches[0]!.data() as PagerEvent | undefined;
    const jobRef = db.collection("eventJobs").doc(eventRef.id);
    const [job] = event
      ? await tx.getAll(jobRef, {
          fieldMask: ["state", "expiresAt", "initialDispatch"],
        })
      : [];
    const previous = event?.receptions ?? [];
    const position = sessionPosition(previous, receivedTime);
    const content = event?.content ?? matcher.content;
    const reception = {
      ric: page.ric,
      time: page.receivedAt,
      ...unitDetails.safeParse(unit!.data()).data,
    };
    const receptions = [...previous, reception].sort((a, b) =>
      a.time.localeCompare(b.time),
    );
    const notification = pagerNotification({
      eventId: eventRef.id,
      sourceId: page.sourceId,
      content,
      reception,
      receptions,
      position,
      previous: event?.session,
    });

    // Merge keeps corrected starts for alerts queued by other receivers.
    tx.set(
      eventRef,
      {
        ...(!event && { function: page.function, content }),
        receptions,
        ...(notification && { session: notification.timing }),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );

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

    return notification?.alert;
  });
}
