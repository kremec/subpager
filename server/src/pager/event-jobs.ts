import {
  FieldValue,
  GrpcStatus,
  type Firestore,
} from "firebase-admin/firestore";
import {
  EventJobState,
  type EventJob,
  type QueuedEvent,
  type EventClaim,
  type EventResult,
} from "@/types/pager/event-job";
import { isObject } from "@/validation";
import { extractLocation } from "@/location";
import { createErrorReporter } from "@/log";
import { OpenAIError } from "@/openai";
import { eventJob, publishSpinMatch } from "@/spin";
import { hasNewReports, matchSpinEvent } from "@/spin/match";
import type { SpinSync } from "@/spin/sync";

export class EventJobs {
  private pausedUntil = 0;
  private pending?: { job: EventClaim; result: EventResult; at: number };
  private offlineUntil = 0;
  private contention = new Map<string, number>();
  private storage = createErrorReporter("eventJobs");
  private report = createErrorReporter("Event processing");

  constructor(
    private db: Firestore,
    private catalog: SpinSync | undefined,
    private key = "",
  ) {}

  next(jobs: QueuedEvent[]) {
    if (this.pending) return { id: this.pending.job.id, at: this.pending.at };
    let next;
    const now = Date.now();
    for (const [id, at] of this.contention)
      if (at <= now) this.contention.delete(id);
    for (const job of jobs) {
      const at = Math.max(
        this.dueAt(job),
        this.offlineUntil,
        this.contention.get(job.id) ?? 0,
      );
      if (job.state === EventJobState.LOCATION && at <= now)
        return { id: job.id, at };
      if (at < (next?.at ?? Infinity)) next = { id: job.id, at };
    }
    return next;
  }

  // A receiver without an API key can still remove expired matching jobs.
  private dueAt(job: EventJob) {
    const locating = job.state === EventJobState.LOCATION;
    const expiry = locating ? Infinity : job.expiresAt;
    const ready =
      this.key &&
      (locating || (this.catalog && hasNewReports(job, this.catalog)));
    const attempt = ready
      ? Math.max(this.pausedUntil, job.nextAttempt)
      : Infinity;
    return Math.max(job.leaseUntil, Math.min(attempt, expiry));
  }

  private async claim(id: string): Promise<EventClaim | undefined> {
    const ref = this.db.collection("eventJobs").doc(id);
    return this.db.runTransaction(async (tx) => {
      const job = (await tx.get(ref)).data() as EventJob | undefined;
      const now = Date.now();
      if (!job?.active || this.dueAt(job) > now) return;
      if (job.state !== EventJobState.LOCATION && job.expiresAt <= now) {
        tx.delete(ref);
        return;
      }
      if (job.leaseUntil) {
        tx.update(ref, this.retry(job, new Error("Worker lease expired")));
        return;
      }
      const event = await tx.get(this.db.collection("pagerEvents").doc(id));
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
        ref,
        pager: event.ref,
        content: event.get("content"),
        receptions: event.get("receptions"),
        location: event.get("location"),
        spinRejectedEventIds: event.get("spinRejectedEventIds"),
      };
    });
  }

  private retry(job: EventJob, error: unknown) {
    const status = error instanceof OpenAIError ? error.status : undefined;
    const blocked = status === 401 || status === 403 || status === 429;
    const failures = blocked ? job.failures : job.failures + 1;
    const active = blocked || (status !== 400 && failures < 5);
    const release = {
      lastError: error instanceof Error ? error.message : String(error),
      claimId: FieldValue.delete(),
      leaseUntil: 0,
    };
    // A bad extraction must not permanently prevent matching the original text.
    if (!active && job.state === EventJobState.LOCATION)
      return {
        ...release,
        state: EventJobState.WAITING,
        failures: 0,
        nextAttempt: Date.now(),
      };

    const delay = blocked
      ? 3_600_000
      : Math.min(300_000, 15_000 * 2 ** (failures - 1));
    const nextAttempt = Date.now() + delay;
    if (blocked) this.pausedUntil = nextAttempt;
    return {
      ...release,
      active,
      failures,
      state: active ? job.state : EventJobState.FAILED,
      nextAttempt,
    };
  }

  private async commit(job: EventClaim, result: EventResult) {
    const { ref, pager } = job;
    await this.db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      // Another receiver, a manual edit or a deletion can invalidate the claim.
      if (current.get("claimId") !== job.claimId) return;
      if ("retry" in result) {
        tx.update(ref, result.retry);
        return;
      }
      const expiresAt: number = current.get("expiresAt");
      const expired = expiresAt <= Date.now();
      if ("location" in result) {
        if ((job.location ?? null) !== result.location)
          tx.update(pager, {
            ...result,
            updatedAt: FieldValue.serverTimestamp(),
          });
        if (expired) tx.delete(ref);
        else tx.set(ref, eventJob(expiresAt));
        return;
      }

      // Release a stale decision without resetting retry history.
      if (!expired && result.revision !== this.catalog?.revision) {
        tx.update(ref, { leaseUntil: 0, claimId: FieldValue.delete() });
        return;
      }
      const next = await publishSpinMatch(tx, job, result, expiresAt);
      if (next) tx.set(ref, next);
      else tx.delete(ref);
    });
  }

  private async process(job: EventClaim): Promise<EventResult> {
    try {
      const result =
        job.state === EventJobState.LOCATION
          ? await extractLocation(job.content, this.key)
          : await matchSpinEvent(job, this.catalog!, this.key);
      this.report(null);
      return result;
    } catch (error) {
      const retry = this.retry(job, error);
      this.report(retry.lastError);
      return { retry };
    }
  }

  async run(id: string) {
    try {
      if (!this.pending) {
        const job = await this.claim(id);
        if (!job) return;
        this.pending = { job, result: await this.process(job), at: 0 };
      }
      await this.commit(this.pending.job, this.pending.result);
      this.pending = undefined;
      this.storage(null);
    } catch (error) {
      // Keep paid results. Contention delays just one page; an outage
      // must not cause another transaction for every other due page.
      const at = Date.now() + 15_000;
      if (this.pending) this.pending.at = at;
      else if (isObject(error) && error.code === GrpcStatus.ABORTED)
        this.contention.set(id, at);
      else this.offlineUntil = at;
      this.storage(error instanceof Error ? error.message : String(error));
    }
  }
}
