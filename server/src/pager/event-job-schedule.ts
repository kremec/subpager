import { GrpcStatus } from "firebase-admin/firestore";

import { OpenAIError } from "@/openai";
import { errorMessage } from "@/log";
import { hasNewReports } from "@/spin/review";
import type { SpinCatalog } from "@/types/spin/catalog";
import {
  EventJobState,
  type EventJob,
  type QueuedEvent,
} from "@/types/pager/event-job";
import { isObject } from "@/validation";

export class EventJobSchedule {
  private apiPausedUntil = 0;
  private storagePausedUntil = 0;
  private contestedUntil = new Map<string, number>();

  constructor(
    private catalog: SpinCatalog,
    private hasApiKey: boolean,
  ) {}

  next(jobs: QueuedEvent[]) {
    const now = Date.now();
    for (const [id, until] of this.contestedUntil) {
      if (until <= now) this.contestedUntil.delete(id);
    }

    let next;
    for (const job of jobs) {
      const at = Math.max(
        this.dueAt(job),
        this.storagePausedUntil,
        this.contestedUntil.get(job.id) ?? 0,
      );

      // Ready location extractions take precedence over report matching.
      if (job.state === EventJobState.LOCATION && at <= now)
        return { id: job.id, at };
      if (at < (next?.at ?? Infinity)) next = { id: job.id, at };
    }
    return next;
  }

  // Recheck the live job in the claim transaction, not just the listener copy.
  dueAt(job: EventJob) {
    const attempt = this.canProcess(job)
      ? Math.max(this.apiPausedUntil, job.nextAttempt)
      : Infinity;

    // Even receivers without an API key can remove expired matching jobs.
    if (job.state === EventJobState.LOCATION)
      return Math.max(job.leaseUntil, attempt);
    return Math.max(job.leaseUntil, Math.min(attempt, job.expiresAt));
  }

  private canProcess(job: EventJob) {
    if (!this.hasApiKey) return false;
    if (job.state === EventJobState.LOCATION) return true;

    return hasNewReports(job, this.catalog);
  }

  pauseApi(until: number) {
    this.apiPausedUntil = until;
  }

  deferClaim(id: string, error: unknown, until: number) {
    // Contention affects one page. During an outage, pause all claims.
    if (isObject(error) && error.code === GrpcStatus.ABORTED)
      this.contestedUntil.set(id, until);
    else this.storagePausedUntil = until;
  }
}

// A transaction may evaluate this policy more than once. Only the worker
// handling an actual API response can pause other jobs.
export function retryUpdate(job: EventJob, error: unknown, now: number) {
  const status = error instanceof OpenAIError ? error.status : undefined;
  const pauseApi = status === 401 || status === 403 || status === 429;
  const failures = pauseApi ? job.failures : job.failures + 1;
  const active = pauseApi || (status !== 400 && failures < 5);
  const lastError = errorMessage(error);

  // Failed extraction still allows matching against the original text.
  if (!active && job.state === EventJobState.LOCATION) {
    return {
      pauseApi,
      retry: {
        lastError,
        state: EventJobState.WAITING,
        failures: 0,
        nextAttempt: now,
      },
    };
  }

  const delay = pauseApi
    ? 3_600_000
    : Math.min(300_000, 15_000 * 2 ** (failures - 1));
  return {
    pauseApi,
    retry: {
      lastError,
      active,
      failures,
      state: active ? job.state : EventJobState.FAILED,
      nextAttempt: now + delay,
    },
  };
}
