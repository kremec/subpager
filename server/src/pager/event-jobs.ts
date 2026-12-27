import { FieldValue, type Firestore } from "firebase-admin/firestore";

import { watchQuery } from "@/firestore/watch-query";
import { extractLocation } from "@/location";
import { createErrorReporter, errorMessage } from "@/log";
import { OpenAIError } from "@/openai";
import { newEventJob } from "@/pager/event-job";
import { schedule } from "@/schedule";
import { GeocodeError } from "@/spin/geocode";
import { publishSpinMatch } from "@/spin/publish";
import { hasNewReports, reviewReports } from "@/spin/review";
import {
  EventJobState,
  type EventClaim,
  type EventJob,
  type EventResult,
} from "@/types/pager/event-job";
import type { SpinCatalog } from "@/types/spin/catalog";

const MAX_ATTEMPTS = 5;

export function startEventJobs(
  db: Firestore,
  catalog: SpinCatalog = { reports: [], revision: "" },
  key = "",
) {
  const report = createErrorReporter("Event processing");
  let apiPausedUntil = 0;
  let jobs: (EventJob & { id: string })[] = [];
  let pending: { job: EventClaim; result: EventResult } | undefined;

  // The claim transaction rechecks this deadline against the latest job.
  function dueAt(job: EventJob) {
    const locating = job.state === EventJobState.LOCATION;
    const canProcess = key && (locating || hasNewReports(job, catalog));
    const attempt = canProcess
      ? Math.max(apiPausedUntil, job.nextAttempt)
      : Infinity;

    // Even receivers without an API key can remove expired matching jobs.
    const due = locating ? attempt : Math.min(attempt, job.expiresAt);
    return Math.max(job.leaseUntil, due);
  }

  function next() {
    if (pending) return { id: pending.job.id, at: 0 };
    const now = Date.now();
    let earliest;
    for (const job of jobs) {
      const at = dueAt(job);
      // Ready location extractions take precedence over report matching.
      if (job.state === EventJobState.LOCATION && at <= now)
        return { id: job.id, at };
      if (at < (earliest?.at ?? Infinity)) earliest = { id: job.id, at };
    }
    return earliest;
  }

  async function claim(id: string): Promise<EventClaim | undefined> {
    const ref = db.collection("eventJobs").doc(id);
    return db.runTransaction(async (tx) => {
      const [stored, event] = await tx.getAll(
        ref,
        db.collection("pagerEvents").doc(id),
      );
      const job = stored!.data() as EventJob | undefined;
      const now = Date.now();
      if (!job || dueAt(job) > now) return;

      const locating = job.state === EventJobState.LOCATION;
      const obsolete =
        !event!.exists ||
        event!.get("deleted") ||
        event!.get("spinEvent.id") !== job.reviewEventId;
      const exhausted = job.failures >= MAX_ATTEMPTS;
      // Failed extraction still allows matching against the original text.
      if (locating && exhausted && !obsolete) {
        tx.set(ref, newEventJob(job.expiresAt));
        return;
      }
      if (obsolete || exhausted || (!locating && job.expiresAt <= now)) {
        tx.delete(ref);
        return;
      }

      const lease = {
        claimId: crypto.randomUUID(),
        // Leaves time to retry a failed write before another receiver pays again.
        leaseUntil: now + 180_000,
        failures: job.failures + 1,
      };
      tx.update(ref, lease);
      return {
        ...job,
        ...lease,
        id,
        eventRef: event!.ref,
        content: event!.get("content"),
        receptions: event!.get("receptions"),
        location: event!.get("location"),
        spinRejectedEventIds: event!.get("spinRejectedEventIds"),
      };
    });
  }

  async function processJob(job: EventClaim): Promise<EventResult> {
    try {
      const result = await (job.state === EventJobState.LOCATION
        ? extractLocation(job.content, key)
        : reviewReports(job, catalog, key));
      report(null);
      return result;
    } catch (error) {
      report(errorMessage(error));
      const status = error instanceof OpenAIError ? error.status : undefined;
      const { failures } = job;
      if (status === 401 || status === 403 || status === 429) {
        // The account is the problem, not this page.
        apiPausedUntil = Date.now() + 3_600_000;
        return { nextAttempt: apiPausedUntil, failures: failures - 1 };
      }
      // Matching can wait for GURS. Nothing has been paid for yet.
      if (error instanceof GeocodeError)
        return { nextAttempt: Date.now() + 600_000, failures: failures - 1 };
      const exhausted = status === 400 || failures >= MAX_ATTEMPTS;
      const delay = exhausted ? 0 : 15_000 * 2 ** (failures - 1);
      return {
        nextAttempt: Date.now() + delay,
        failures: exhausted ? MAX_ATTEMPTS : failures,
      };
    }
  }

  async function commit(job: EventClaim, result: EventResult) {
    const ref = db.collection("eventJobs").doc(job.id);
    const release = { claimId: FieldValue.delete(), leaseUntil: 0 };
    await db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      // Another receiver, a manual edit or a deletion can invalidate the claim.
      if (current.get("claimId") !== job.claimId) return;

      if ("nextAttempt" in result) {
        tx.update(ref, { ...release, ...result });
        return;
      }

      const expiresAt: number = current.get("expiresAt");
      const expired = expiresAt <= Date.now();
      if ("location" in result) {
        const updatedAt = FieldValue.serverTimestamp();
        if ((job.location ?? null) !== result.location)
          tx.update(job.eventRef, { ...result, updatedAt });
        if (expired) tx.delete(ref);
        else tx.set(ref, newEventJob(expiresAt));
        return;
      }

      // Release a stale decision without resetting retry history.
      if (!expired && result.revision !== catalog.revision) {
        tx.update(ref, { ...release, failures: job.failures - 1 });
        return;
      }

      const next = await publishSpinMatch(tx, job, result, expiresAt);
      if (next) tx.set(ref, next);
      else tx.delete(ref);
    });
  }

  async function run({ id }: { id: string }) {
    // Retry a failed write without repeating the paid work.
    if (!pending) {
      const job = await claim(id);
      if (!job) return;
      pending = { job, result: await processJob(job) };
    }
    await commit(pending.job, pending.result);
    pending = undefined;
  }

  const timer = schedule("eventJobs", next, run);
  const query = db.collection("eventJobs").where("active", "==", true);
  const unsubscribe = watchQuery("eventJobs", query, (docs = []) => {
    jobs = docs.map((doc) => ({ ...(doc.data() as EventJob), id: doc.id }));
    timer.wake();
  });

  return {
    wake: timer.wake,
    stop() {
      unsubscribe();
      return timer.stop();
    },
  };
}
