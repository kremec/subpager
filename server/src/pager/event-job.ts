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
