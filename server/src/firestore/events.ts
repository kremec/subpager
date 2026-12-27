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
import { NotificationBatch } from "@/types/pager/event-target";
import { PageType, type PagerEvent, type Reception } from "@/types/pager/page";
import { unitDetails } from "@/types/pager/ric-unit";
import { pageMatcher } from "@/pager/group";
import { EventJobState } from "@/types/pager/event-job";
import type { PushSession } from "@/types/notifications/push-session";
import { eventJob, SPIN_MATCHING_HORIZON } from "@/spin";

export class FirebaseInputError extends Error {}

async function findTarget(
  db: Firestore,
  tx: Transaction,
  page: Reception,
  group: ReturnType<typeof pageMatcher>,
) {
  const events = db.collection("pagerEvents");
  const days = db.collection("pagerDays");
  const [source, unit, index] = (await tx.getAll(
    events.doc(page.sourceId),
    db.collection("ricUnits").doc(String(page.ric)),
    days.doc(group.day),
  )) as [DocumentSnapshot, DocumentSnapshot, DocumentSnapshot];

  if (source.exists) {
    if (
      source.get("deleted") === true ||
      group.isReplay(source.data() as PagerEvent)
    )
      return;
    throw new FirebaseInputError(
      `Source ID ${page.sourceId} has conflicting content`,
    );
  }

  const matches = [];
  for (const day of group.days) {
    const doc = day === group.day ? index : await tx.get(days.doc(day));
    const entries: { id: string; key: string }[] = doc.get("entries") ?? [];
    const refs = entries
      .filter(({ key }) => key === group.key)
      .map(({ id }) => events.doc(id));
    if (!refs.length) continue;
    for (const event of await tx.getAll(...refs)) {
      const candidate = event.data() as PagerEvent | undefined;
      if (!candidate || !group.matches(candidate)) continue;
      // Deleted events and adjacent dates suppress echoes but cannot gain rows.
      if (group.isEcho(candidate)) return;
      if (day === group.day && event.get("deleted") !== true)
        matches.push({ event, time: candidate.receptions[0]!.time });
    }
  }
  matches.sort(
    (a, b) =>
      a.time.localeCompare(b.time) || a.event.id.localeCompare(b.event.id),
  );
  return { event: matches[0]?.event ?? source, index: index.ref, unit };
}

// Keep all reads ahead of writes. Only the committed transaction returns an alert.
export async function ingest(db: Firestore, page: Reception) {
  if (page.type === PageType.TONE) return;
  const now = Date.now();
  const group = pageMatcher(page);
  const { receivedTime, key } = group;
  return db.runTransaction(async (tx) => {
    const target = await findTarget(db, tx, page, group);
    if (!target) return;
    const { event, index, unit } = target;
    const fresh = receivedTime + notificationTtlMs > now;
    const push = db.collection("pushSessions").doc(event.id);
    const jobs = db.collection("eventJobs").doc(event.id);
    const [job, session] = event.exists
      ? await tx.getAll(jobs, ...(fresh ? [push] : []))
      : [];

    const previous: PagerReception[] = event.get("receptions") ?? [];
    const reception = {
      ric: page.ric,
      time: new Date(receivedTime).toISOString(),
      ...unitDetails.safeParse(unit.data()).data,
    };
    const content: string = event.get("content") ?? group.content;
    const batch = notificationBatch(previous, receivedTime);
    const receptions = [...previous, reception].sort((a, b) =>
      a.time.localeCompare(b.time),
    );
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
      { event, content, receivedTime, reception, receptions, batch },
      page.sourceId,
      now,
      session?.data() as PushSession | undefined,
    );
    if (alert) tx.set(push, alert.session);
    return alert;
  });
}
