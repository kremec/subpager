import { EventJobState, type EventJob } from "@/types/pager/event-job";

export const SPIN_MATCHING_HORIZON = 3 * 86_400_000;

// Replacing the whole job drops any old claim, so a late worker cannot publish.
export function newEventJob(
  expiresAt: number,
  reviewEventId?: string,
  state = EventJobState.WAITING,
): EventJob {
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
