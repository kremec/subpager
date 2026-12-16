import { EventJobState } from "@/types/pager/event-job";
import type { SpinEvent } from "@shared/events";
import {
  FieldValue,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import { JobQueue } from "@/types/job-queue";
import { hasSpinReport, publicSpinEvent, spinRevision } from "@/spin/feed";

export const SPIN_MATCHING_HORIZON = 3 * 86_400_000;

// Replacing the whole job drops any old claim, so a late worker cannot publish.
export function eventJob(
  expiresAt: number,
  reviewEventId?: string,
  state: EventJobState.LOCATION | EventJobState.WAITING = EventJobState.WAITING,
) {
  return {
    active: true,
    state,
    expiresAt,
    nextAttempt: Date.now(),
    failures: 0,
    leaseUntil: 0,
    ...(reviewEventId && { reviewEventId }),
  };
}

// A report belongs to all its links; delete it only with the last one.
export async function orphanedSpinEvent(
  tx: Transaction,
  pagerEvent: DocumentSnapshot,
) {
  const id = pagerEvent.get("spinEvent.id");
  if (!id) return;
  const db = pagerEvent.ref.firestore;
  const links = await tx.get(
    db.collection("pagerEvents").where("spinEvent.id", "==", id).limit(2),
  );
  if (links.size === 1) return db.collection("spinEvents").doc(id);
}

// Publish the report, its feed copies and any needed rechecks atomically.
export async function updateSpinReport(
  tx: Transaction,
  previous: DocumentSnapshot,
  report: SpinEvent,
  {
    previousRevision,
    publishingId,
  }: { previousRevision?: string; publishingId?: string },
) {
  const db = previous.ref.firestore;
  const links = await tx.get(
    db.collection("pagerEvents").where("spinEvent.id", "==", report.id),
  );
  const others = links.docs.filter((doc) => doc.id !== publishingId);
  const now = Date.now();
  const updatedAt = FieldValue.serverTimestamp();
  tx.update(
    previous.ref,
    { ...report, updatedAt },
    { lastUpdateTime: previous.updateTime },
  );
  for (const pagerEvent of others) {
    tx.update(pagerEvent.ref, { spinEvent: report, updatedAt });
    const expiresAt =
      Date.parse(pagerEvent.get("receptions").at(-1).time) +
      SPIN_MATCHING_HORIZON;
    if (expiresAt > now)
      tx.set(db.collection(JobQueue.EVENT).doc(pagerEvent.id), {
        ...eventJob(expiresAt, report.id),
        // Wait for the corrected catalog instead of paying to recheck the old one.
        ...(previousRevision && { checkedRevision: previousRevision }),
      });
  }
}

export async function unlinkSpinEvent(db: Firestore, pagerEventId: string) {
  return db.runTransaction(async (tx) => {
    const rootRef = db.collection("pagerEvents").doc(pagerEventId);
    const root = await tx.get(rootRef);
    if (!root.exists) throw new Error("Pager event not found");
    if (root.get("deleted") === true) return false;
    const eventId = root.get("spinEvent.id");
    if (typeof eventId !== "string") return false;
    const expiresAt =
      Date.parse(root.get("receptions").at(-1).time) + SPIN_MATCHING_HORIZON;
    const jobRef = db.collection(JobQueue.EVENT).doc(pagerEventId);
    await linkSpinEvent(tx, root);
    if (expiresAt > Date.now()) tx.set(jobRef, eventJob(expiresAt));
    else tx.delete(jobRef);
    return true;
  });
}

// A published narrative takes precedence over a provisional candidate.
export async function linkSpinEvent(
  tx: Transaction,
  pager: DocumentSnapshot,
  candidate?: SpinEvent,
) {
  const db = pager.ref.firestore;
  const oldId = pager.get("spinEvent.id");
  const changed = oldId !== candidate?.id;
  const orphan = changed ? await orphanedSpinEvent(tx, pager) : undefined;
  let report = candidate;
  if (report) {
    const event = await tx.get(db.collection("spinEvents").doc(report.id));
    if (!event.exists)
      tx.create(event.ref, {
        ...report,
        updatedAt: FieldValue.serverTimestamp(),
      });
    else {
      const published = publicSpinEvent({
        ...event.data(),
        id: event.id,
      } as SpinEvent);
      if (hasSpinReport(report) && !hasSpinReport(published)) {
        report = { ...published, ...report };
        await updateSpinReport(tx, event, report, { publishingId: pager.id });
      } else report = published;
    }
  }
  if (
    !changed &&
    report &&
    spinRevision(publicSpinEvent(pager.get("spinEvent"))) ===
      spinRevision(report)
  )
    return report;
  tx.update(pager.ref, {
    spinEvent: report ?? FieldValue.delete(),
    ...(oldId &&
      changed && { spinRejectedEventIds: FieldValue.arrayUnion(oldId) }),
    updatedAt: FieldValue.serverTimestamp(),
  });
  if (orphan) tx.delete(orphan);
  return report;
}
