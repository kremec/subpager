import { GrpcStatus, type Firestore } from "firebase-admin/firestore";

import { watchQuery } from "@/firestore/watch-query";
import { extractLocation } from "@/location";
import { createErrorReporter, errorMessage } from "@/log";
import { retryUpdate } from "@/pager/event-job";
import { claimEventJob, commitEventJob } from "@/pager/event-job-store";
import { schedule } from "@/schedule";
import { hasNewReports, reviewReports } from "@/spin/review";
import {
  EventJobState,
  type EventClaim,
  type EventJob,
  type EventResult,
  type QueuedEvent,
} from "@/types/pager/event-job";
import type { SpinCatalog } from "@/types/spin/catalog";
import { isObject } from "@/validation";

interface PendingCommit {
  job: EventClaim;
  result: EventResult;
  retryAt: number;
}

export function startEventJobs(
  db: Firestore,
  catalog: SpinCatalog = { reports: [], revision: "" },
  key = "",
) {
  const reportStorage = createErrorReporter("eventJobs");
  const reportProcessing = createErrorReporter("Event processing");
  const contestedUntil = new Map<string, number>();
  let apiPausedUntil = 0;
  let storagePausedUntil = 0;
  let jobs: QueuedEvent[] | undefined;
  let pending: PendingCommit | undefined;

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
    if (!jobs) return;
    if (pending) return { id: pending.job.id, at: pending.retryAt };

    const now = Date.now();
    for (const [id, until] of contestedUntil) {
      if (until <= now) contestedUntil.delete(id);
    }

    let earliest;
    for (const job of jobs) {
      const at = Math.max(
        dueAt(job),
        storagePausedUntil,
        contestedUntil.get(job.id) ?? 0,
      );
      // Ready location extractions take precedence over report matching.
      if (job.state === EventJobState.LOCATION && at <= now)
        return { id: job.id, at };
      if (at < (earliest?.at ?? Infinity)) earliest = { id: job.id, at };
    }
    return earliest;
  }

  async function processJob(job: EventClaim): Promise<EventResult> {
    try {
      const result =
        job.state === EventJobState.LOCATION
          ? await extractLocation(job.content, key)
          : await reviewReports(job, catalog, key);
      reportProcessing(null);
      return result;
    } catch (error) {
      const { retry, pauseApi } = retryUpdate(job, error, Date.now());
      if (pauseApi) apiPausedUntil = retry.nextAttempt;
      reportProcessing(retry.lastError);
      return { retry };
    }
  }

  async function run(id: string) {
    try {
      // Retry a failed write without repeating the paid work.
      if (!pending) {
        const job = await claimEventJob(db, id, dueAt);
        if (!job) return reportStorage(null);
        const result = await processJob(job);
        pending = { job, result, retryAt: 0 };
      }
      await commitEventJob(db, pending.job, pending.result, catalog);
      pending = undefined;
      reportStorage(null);
    } catch (error) {
      const retryAt = Date.now() + 15_000;
      // Contention affects one page. During an outage, pause all claims.
      if (pending) pending.retryAt = retryAt;
      else if (isObject(error) && error.code === GrpcStatus.ABORTED)
        contestedUntil.set(id, retryAt);
      else storagePausedUntil = retryAt;
      reportStorage(errorMessage(error));
    }
  }

  const timer = schedule(next, ({ id }) => run(id));
  const query = db.collection("eventJobs").where("active", "==", true);
  const unsubscribe = watchQuery("eventJobs", query, (docs) => {
    jobs = docs?.map((doc) => ({ ...(doc.data() as EventJob), id: doc.id }));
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
