import { errorMessage } from "@/log";
import { OpenAIError } from "@/openai";
import { EventJobState, type EventJob } from "@/types/pager/event-job";

export const SPIN_MATCHING_HORIZON = 3 * 86_400_000;

// Replacing the whole job drops any old claim, so a late worker cannot publish.
export function newEventJob(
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

export function matchingDeadline(receivedAt: number) {
  return receivedAt + SPIN_MATCHING_HORIZON;
}

// Recover the reception time that set this job's deadline.
export function dispatchTime(job: EventJob) {
  return job.expiresAt - SPIN_MATCHING_HORIZON;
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
