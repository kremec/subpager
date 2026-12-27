import type { Firestore } from "firebase-admin/firestore";

import { extractLocation } from "@/location";
import { createErrorReporter } from "@/log";
import { EventJobSchedule } from "@/pager/event-job-schedule";
import { claimEventJob, commitEventJob } from "@/pager/event-job-store";
import { SPIN_MATCHING_HORIZON } from "@/spin";
import {
  isSpinCandidate,
  matchSpinEvent,
  needsSpinAddress,
} from "@/spin/match";
import type { SpinSync } from "@/spin/sync";
import {
  EventJobState,
  type EventClaim,
  type EventResult,
  type QueuedEvent,
  type SpinMatch,
} from "@/types/pager/event-job";

interface PendingCommit {
  job: EventClaim;
  result: EventResult;
  retryAt: number;
}

export class EventJobs {
  private schedule: EventJobSchedule;
  private pending?: PendingCommit;
  private reportStorage = createErrorReporter("eventJobs");
  private reportProcessing = createErrorReporter("Event processing");

  constructor(
    private db: Firestore,
    private catalog: SpinSync | undefined,
    private key = "",
  ) {
    this.schedule = new EventJobSchedule(catalog, !!key);
  }

  next(jobs: QueuedEvent[]) {
    if (this.pending)
      return { id: this.pending.job.id, at: this.pending.retryAt };
    return this.schedule.next(jobs);
  }

  async run(id: string) {
    try {
      // If the previous write failed, retry only the commit, never the paid work.
      if (!this.pending) {
        const job = await claimEventJob(this.db, id, this.schedule);
        if (!job) return this.reportStorage(null);

        const result = await this.process(job);
        this.pending = { job, result, retryAt: 0 };
      }

      const { job, result } = this.pending;
      await commitEventJob(this.db, job, result, this.catalog);
      this.pending = undefined;
      this.reportStorage(null);
    } catch (error) {
      const retryAt = Date.now() + 15_000;
      if (this.pending) this.pending.retryAt = retryAt;
      else this.schedule.deferClaim(id, error, retryAt);
      this.reportStorage(
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async process(job: EventClaim): Promise<EventResult> {
    try {
      const result =
        job.state === EventJobState.LOCATION
          ? await extractLocation(job.content, this.key)
          : await this.match(job);
      this.reportProcessing(null);
      return result;
    } catch (error) {
      const retry = this.schedule.retry(job, error);
      this.reportProcessing(retry.lastError);
      return { retry };
    }
  }

  private async match(job: EventClaim): Promise<SpinMatch> {
    const { reports, revision } = this.catalog!;
    const checked = new Set(job.checkedReports);

    // A new incident isn't new evidence for a previously declined report.
    // Reviews still need the other candidates in case the link is invalid.
    const declined = new Set<string>();
    if (!job.reviewEventId) {
      for (const { event, hash } of reports) {
        if (checked.has(hash)) declined.add(event.id);
      }
    }

    const decision = await matchSpinEvent(
      job,
      reports.map(({ event }) => event),
      this.key,
      declined,
    );

    // Retry a failed lookup once, then wait for a catalog change. Never
    // mark skipped reports checked, including those outside the window.
    const deferred = decision.deferred && job.state !== EventJobState.LOOKUP;
    const dispatch = job.expiresAt - SPIN_MATCHING_HORIZON;
    for (const { event, hash } of reports) {
      if (decision.deferred && needsSpinAddress(event)) continue;
      if (isSpinCandidate(event, dispatch, job.reviewEventId))
        checked.add(hash);
    }
    return { ...decision, revision, deferred, checkedReports: [...checked] };
  }
}
