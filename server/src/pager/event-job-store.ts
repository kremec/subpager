import { FieldValue, type Firestore } from "firebase-admin/firestore";

import { retryUpdate, type EventJobSchedule } from "@/pager/event-job-schedule";
import { newEventJob } from "@/pager/event-job";
import { publishSpinMatch } from "@/spin/publish";
import type { SpinCatalog } from "@/types/spin/catalog";
import {
  EventJobState,
  type EventClaim,
  type EventJob,
  type EventResult,
} from "@/types/pager/event-job";

const releasedLease = { claimId: FieldValue.delete(), leaseUntil: 0 };

export async function claimEventJob(
  db: Firestore,
  id: string,
  schedule: EventJobSchedule,
): Promise<EventClaim | undefined> {
  const ref = db.collection("eventJobs").doc(id);
  return db.runTransaction(async (tx) => {
    const job = (await tx.get(ref)).data() as EventJob | undefined;
    const now = Date.now();
    if (!job?.active || schedule.dueAt(job) > now) return;

    if (job.state !== EventJobState.LOCATION && job.expiresAt <= now) {
      tx.delete(ref);
      return;
    }
    if (job.leaseUntil) {
      const { retry } = retryUpdate(
        job,
        new Error("Worker lease expired"),
        now,
      );
      tx.update(ref, { ...releasedLease, ...retry });
      return;
    }

    const event = await tx.get(db.collection("pagerEvents").doc(id));
    if (
      !event.exists ||
      event.get("deleted") ||
      event.get("spinEvent.id") !== job.reviewEventId
    ) {
      tx.delete(ref);
      return;
    }

    const lease = { claimId: crypto.randomUUID(), leaseUntil: now + 60_000 };
    tx.update(ref, lease);
    return {
      ...job,
      ...lease,
      id,
      jobRef: ref,
      eventRef: event.ref,
      content: event.get("content"),
      receptions: event.get("receptions"),
      location: event.get("location"),
      spinRejectedEventIds: event.get("spinRejectedEventIds"),
    };
  });
}

export async function commitEventJob(
  db: Firestore,
  job: EventClaim,
  result: EventResult,
  catalog: SpinCatalog,
) {
  const { jobRef, eventRef } = job;
  await db.runTransaction(async (tx) => {
    const current = await tx.get(jobRef);
    // Another receiver, a manual edit or a deletion can invalidate the claim.
    if (current.get("claimId") !== job.claimId) return;

    if ("retry" in result) {
      tx.update(jobRef, { ...releasedLease, ...result.retry });
      return;
    }

    const expiresAt: number = current.get("expiresAt");
    const expired = expiresAt <= Date.now();
    if ("location" in result) {
      if ((job.location ?? null) !== result.location)
        tx.update(eventRef, {
          ...result,
          updatedAt: FieldValue.serverTimestamp(),
        });
      if (expired) tx.delete(jobRef);
      else tx.set(jobRef, newEventJob(expiresAt));
      return;
    }

    // Release a stale decision without resetting retry history.
    if (!expired && result.revision !== catalog.revision) {
      tx.update(jobRef, releasedLease);
      return;
    }

    const next = await publishSpinMatch(tx, job, result, expiresAt);
    if (next) tx.set(jobRef, next);
    else tx.delete(jobRef);
  });
}
