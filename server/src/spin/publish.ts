import { isDeepStrictEqual } from "node:util";

import {
  FieldValue,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";

import { matchingDeadline, newEventJob } from "@/pager/event-job";
import {
  EventJobState,
  type EventClaim,
  type SpinMatch,
} from "@/types/pager/event-job";
import {
  spinReport,
  type CachedReport,
  type SpinReport,
} from "@/types/spin/catalog";

// Return the next job only if this link still needs review.
export async function publishSpinMatch(
  tx: Transaction,
  job: EventClaim,
  result: SpinMatch,
  expiresAt: number,
) {
  let link = job.reviewEventId;
  if (result.match || result.invalid) {
    const event = await tx.get(job.eventRef);
    const report = await replaceSpinLink(tx, event, result.match);
    // A peer may have published a different description during inference.
    if (
      result.match?.description &&
      report?.description === result.match.description
    )
      return;
    link = report?.id;
  }
  if (expiresAt <= Date.now()) return;

  return {
    ...newEventJob(expiresAt, link),
    ...(result.retryLookup && {
      state: EventJobState.LOOKUP,
      nextAttempt: Date.now() + 60_000,
    }),
    // A later unit may have moved the matching window during inference.
    ...(expiresAt === job.expiresAt && { checkedRevision: result.revision }),
    checkedReports: result.checkedReports,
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

// The latest read of a report wins, whichever receiver made it.
export async function syncSpinReport(
  doc: DocumentSnapshot,
  local: CachedReport,
  previousRevision: string,
): Promise<CachedReport> {
  const report = spinReport.parse(local);

  function newerFrom(peer: DocumentSnapshot) {
    const published = spinReport.safeParse(peer.data()).data;
    if (isDeepStrictEqual(published, report)) return local;
    const observedAt = peer.updateTime!.toMillis();
    if (published && observedAt > local.observedAt)
      return { ...published, observedAt };
  }

  const newer = newerFrom(doc);
  if (newer) return newer;
  return doc.ref.firestore.runTransaction(async (tx) => {
    // A peer may have corrected or unlinked this report since the query.
    const current = await tx.get(doc.ref);
    if (!current.exists) return local;
    const newer = newerFrom(current);
    if (newer) return newer;
    await updateSpinReport(tx, current, report, { previousRevision });
    return local;
  });
}

interface PublicationOptions {
  previousRevision?: string;
  publishingId?: string;
}

// Publish the report, its feed copies and any needed rechecks atomically.
async function updateSpinReport(
  tx: Transaction,
  previous: DocumentSnapshot,
  report: SpinReport,
  options: PublicationOptions,
) {
  const { previousRevision, publishingId } = options;
  const db = previous.ref.firestore;
  const links = await tx.get(
    db.collection("pagerEvents").where("spinEvent.id", "==", report.id),
  );
  const others = links.docs.filter((doc) => doc.id !== publishingId);
  const now = Date.now();
  const updatedAt = FieldValue.serverTimestamp();
  tx.update(previous.ref, { ...report, updatedAt });
  for (const pagerEvent of others) {
    tx.update(pagerEvent.ref, { spinEvent: report, updatedAt });
    const expiresAt = matchingDeadline(
      Date.parse(pagerEvent.get("receptions").at(-1).time),
    );
    if (expiresAt > now)
      tx.set(db.collection("eventJobs").doc(pagerEvent.id), {
        ...newEventJob(expiresAt, report.id),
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
    const expiresAt = matchingDeadline(
      Date.parse(root.get("receptions").at(-1).time),
    );
    const jobRef = db.collection("eventJobs").doc(pagerEventId);
    await replaceSpinLink(tx, root);
    if (expiresAt > Date.now()) tx.set(jobRef, newEventJob(expiresAt));
    else tx.delete(jobRef);
    return true;
  });
}

// A published narrative takes precedence over a provisional candidate.
async function publishCandidate(
  tx: Transaction,
  pager: DocumentSnapshot,
  candidate: SpinReport,
) {
  const ref = pager.ref.firestore.collection("spinEvents").doc(candidate.id);
  const event = await tx.get(ref);
  if (!event.exists) {
    tx.create(ref, { ...candidate, updatedAt: FieldValue.serverTimestamp() });
    return candidate;
  }

  const published = spinReport.safeParse(event.data()).data;
  if (published && (!candidate.description || published.description))
    return published;

  await updateSpinReport(tx, event, candidate, { publishingId: pager.id });
  return candidate;
}

// Omitting the replacement unlinks the event. Replaced IDs stay rejected.
async function replaceSpinLink(
  tx: Transaction,
  pager: DocumentSnapshot,
  candidate?: SpinReport,
) {
  const oldId = pager.get("spinEvent.id");
  const changed = oldId !== candidate?.id;
  // Check other links before publishing: Firestore requires all reads first.
  const orphan = changed ? await orphanedSpinEvent(tx, pager) : undefined;
  const report = candidate && (await publishCandidate(tx, pager, candidate));
  if (!changed && report && isDeepStrictEqual(pager.get("spinEvent"), report))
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
