import type { Firestore } from "firebase-admin/firestore";

import { watchQuery } from "@/firestore/watch-query";
import { extractLocation } from "@/location";
import { createErrorReporter, errorMessage } from "@/log";
import { EventJobSchedule, retryUpdate } from "@/pager/event-job-schedule";
import { claimEventJob, commitEventJob } from "@/pager/event-job-store";
import { schedule } from "@/schedule";
import { reviewReports } from "@/spin/review";
import {
  EventJobState,
  type EventClaim,
  type EventJob,
  type EventResult,
  type QueuedEvent,
} from "@/types/pager/event-job";
import type { SpinCatalog } from "@/types/spin/catalog";

interface PendingCommit {
  job: EventClaim;
  result: EventResult;
  retryAt: number;
}

export class EventJobs {
  private schedule: EventJobSchedule;
  private jobs?: QueuedEvent[];
  private unsubscribe?: () => void;
  private timer = schedule(
    () => this.jobs && this.next(this.jobs),
    ({ id }) => this.run(id),
  );
  private pending?: PendingCommit;
  private reportStorage = createErrorReporter("eventJobs");
  private reportProcessing = createErrorReporter("Event processing");

  constructor(
    private db: Firestore,
    private catalog: SpinCatalog = { reports: [], revision: "" },
    private key = "",
  ) {
    this.schedule = new EventJobSchedule(catalog, !!key);
  }

  start() {
    const query = this.db.collection("eventJobs").where("active", "==", true);
    this.unsubscribe = watchQuery("eventJobs", query, (docs) => {
      this.jobs = docs?.map((doc) => ({
        ...(doc.data() as EventJob),
        id: doc.id,
      }));
      this.wake();
    });
  }

  wake() {
    this.timer.wake();
  }

  stop() {
    this.unsubscribe?.();
    return this.timer.stop();
  }

  private next(jobs: QueuedEvent[]) {
    if (this.pending)
      return { id: this.pending.job.id, at: this.pending.retryAt };
    return this.schedule.next(jobs);
  }

  private async run(id: string) {
    try {
      // A failed write must never repeat paid work. Finish it before claiming anything else.
      if (!this.pending) {
        const job = await claimEventJob(this.db, id, this.schedule);
        if (!job) return this.reportStorage(null);
        const result = await this.process(job);
        this.pending = { job, result, retryAt: 0 };
      }
      await this.commit(this.pending);
      this.reportStorage(null);
    } catch (error) {
      const retryAt = Date.now() + 15_000;
      if (this.pending) this.pending.retryAt = retryAt;
      else this.schedule.deferClaim(id, error, retryAt);
      this.reportStorage(errorMessage(error));
    }
  }

  private async commit(pending: PendingCommit) {
    const { job, result } = pending;
    await commitEventJob(this.db, job, result, this.catalog);
    this.pending = undefined;
  }

  private async process(job: EventClaim): Promise<EventResult> {
    try {
      const result =
        job.state === EventJobState.LOCATION
          ? await extractLocation(job.content, this.key)
          : await reviewReports(job, this.catalog, this.key);
      this.reportProcessing(null);
      return result;
    } catch (error) {
      const { retry, pauseApi } = retryUpdate(job, error, Date.now());
      if (pauseApi) this.schedule.pauseApi(retry.nextAttempt);
      this.reportProcessing(retry.lastError);
      return { retry };
    }
  }
}
