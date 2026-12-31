import { isDeepStrictEqual } from "node:util";

import {
  FieldValue,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";

import { matchingDeadline, newEventJob, spinCutoff } from "@/pager/event-job";
import { type EventClaim, type SpinMatch } from "@/types/pager/event-job";
import {
  spinReport,
  type CachedReport,
  type SpinReport,
} from "@/types/spin/catalog";

export async function publishSpinMatch(
  tx: Transaction,
  job: EventClaim,
  result: SpinMatch,
  expiresAt: number,
) {
  let link = job.reviewEventId;
  const dispatch = job.initialDispatch ? { initialDispatch: true } : {};
  const report = result.match;
  if (report || result.invalid) {
    const { eventRef } = job;
    const [event, published] = report
      ? await tx.getAll(
          eventRef,
          eventRef.firestore.collection("spinEvents").doc(report.id),
        )
      : [await tx.get(eventRef)];
    // After expiry a peer can correct the link without replacing our claim.
    if (expiresAt <= Date.now()) return;
    if (report) {
      // The subscription can lag a correction made by another receiver.
      if (
        report.eventAt < spinCutoff() ||
        !isDeepStrictEqual(spinReport.safeParse(published!.data()).data, report)
      )
        return {
          ...newEventJob(expiresAt, link),
          ...dispatch,
          checkedRevision: result.revision,
        };
    }
    replaceSpinLink(tx, event!, report);
    if (report?.description) return;
    link = report?.id;
  }
  if (expiresAt <= Date.now()) return;

  return {
    ...newEventJob(expiresAt, link),
    ...dispatch,
    checkedReports: result.checkedReports,
  };
}

function reviewDeadline(pager: DocumentSnapshot) {
  return matchingDeadline(Date.parse(pager.get("receptions").at(-1).time));
}

// Update the catalog, phone copies and review jobs in the same transaction.
export async function publishReports(db: Firestore, reports: CachedReport[]) {
  const events = db.collection("spinEvents");
  await db.runTransaction(async (tx) => {
    const current = await tx.getAll(...reports.map(({ id }) => events.doc(id)));
    const changes = new Map<string, SpinReport>();
    for (const [i, doc] of current.entries()) {
      // A receiver can upload an old observation after reconnecting.
      const local = reports[i]!;
      const previous = doc.get("observedAt") ?? doc.updateTime?.toMillis();
      if (previous >= local.observedAt) continue;
      const report = spinReport.parse(local);
      if (!isDeepStrictEqual(spinReport.safeParse(doc.data()).data, report))
        changes.set(doc.id, report);
    }

    // Even a recreated incident can have links in older phone history.
    const ids = [...changes.keys()];
    const pages = [];
    for (let i = 0; i < ids.length; i += 30) {
      const links = await tx.get(
        db
          .collection("pagerEvents")
          .where("spinEvent.id", "in", ids.slice(i, i + 30))
          .select("spinEvent", "receptions"),
      );
      pages.push(...links.docs);
    }

    const updatedAt = FieldValue.serverTimestamp();
    for (const report of reports)
      if (changes.has(report.id))
        tx.set(events.doc(report.id), { ...report, updatedAt });
    for (const pager of pages) {
      const report = changes.get(pager.get("spinEvent.id"))!;
      if (isDeepStrictEqual(pager.get("spinEvent"), report)) continue;
      tx.update(pager.ref, { spinEvent: report, updatedAt });
      const expiresAt = reviewDeadline(pager);
      // Keep the dispatch classification without reading the job. A changed
      // report invalidates both the in-flight claim and all previous evidence.
      if (expiresAt > Date.now())
        tx.set(
          db.collection("eventJobs").doc(pager.id),
          {
            ...newEventJob(expiresAt, report.id),
            claimId: FieldValue.delete(),
            checkedReports: FieldValue.delete(),
            checkedRevision: FieldValue.delete(),
          },
          { merge: true },
        );
    }
  });
}

export async function unlinkSpinEvent(db: Firestore, pagerEventId: string) {
  return db.runTransaction(async (tx) => {
    const root = await tx.get(db.collection("pagerEvents").doc(pagerEventId));
    if (!root.exists) throw new Error("Pager event not found");
    if (!root.get("spinEvent")) return false;
    const expiresAt = reviewDeadline(root);
    const jobRef = db.collection("eventJobs").doc(pagerEventId);
    replaceSpinLink(tx, root);
    if (expiresAt > Date.now()) tx.set(jobRef, newEventJob(expiresAt));
    else tx.delete(jobRef);
    return true;
  });
}

// Omitting the replacement unlinks the event. Replaced IDs stay rejected.
function replaceSpinLink(
  tx: Transaction,
  pager: DocumentSnapshot,
  report?: SpinReport,
) {
  const oldId = pager.get("spinEvent.id");
  const changed = oldId !== report?.id;
  if (!changed && isDeepStrictEqual(pager.get("spinEvent"), report)) return;
  tx.update(pager.ref, {
    spinEvent: report ?? FieldValue.delete(),
    ...(oldId &&
      changed && { spinRejectedEventIds: FieldValue.arrayUnion(oldId) }),
    updatedAt: FieldValue.serverTimestamp(),
  });
}
