import { dispatchTime } from "@/pager/event-job";
import {
  isSpinCandidate,
  matchSpinEvent,
  requiresDistanceCheck,
} from "@/spin/match";
import {
  EventJobState,
  type EventJob,
  type EventClaim,
  type SpinMatch,
} from "@/types/pager/event-job";
import type { SpinCatalog } from "@/types/spin/catalog";
import type { SpinEvent } from "@shared/events";

// A receiver that can't review the current link must leave alternatives
// unchecked for a peer that has both reports.
function reviewableReports(job: EventJob, catalog: SpinCatalog) {
  const { reports } = catalog;
  if (
    job.reviewEventId &&
    !reports.some(({ event }) => event.id === job.reviewEventId)
  )
    return [];
  return reports;
}

export function hasNewReports(job: EventJob, catalog: SpinCatalog) {
  if (
    job.state === EventJobState.WAITING &&
    job.checkedRevision === catalog.revision
  )
    return false;

  const checked = new Set(job.checkedReports);
  const dispatch = dispatchTime(job);
  return reviewableReports(job, catalog).some(
    ({ event, hash }) =>
      !checked.has(hash) && isSpinCandidate(event, dispatch, job.reviewEventId),
  );
}

export async function reviewReports(
  job: EventClaim,
  catalog: SpinCatalog,
  key: string,
): Promise<SpinMatch> {
  const { revision } = catalog;
  const dispatch = dispatchTime(job);
  const reports = reviewableReports(job, catalog).filter(({ event }) =>
    isSpinCandidate(event, dispatch, job.reviewEventId),
  );
  const checked = new Set(job.checkedReports);
  const declined = new Set<string>();
  const events: SpinEvent[] = [];
  for (const { event, hash } of reports) {
    // Rejected links still count as checked, but never go back to the model.
    if (job.spinRejectedEventIds?.includes(event.id)) continue;
    events.push(event);
    // When reviewing a link, allow alternatives in case that link is invalid.
    if (!job.reviewEventId && checked.has(hash)) declined.add(event.id);
  }

  const { match, invalid, lookupFailed, blocked } = await matchSpinEvent(
    job,
    events,
    key,
    declined,
  );

  // If GURS blocked the current link, the model saw no alternatives either.
  if (!blocked) {
    for (const { event, hash } of reports) {
      if (lookupFailed && requiresDistanceCheck(event)) continue;
      checked.add(hash);
    }
  }

  return {
    match,
    invalid,
    revision,
    checkedReports: [...checked],
    // After one retry, wait for the catalog to change.
    retryLookup: lookupFailed && job.state !== EventJobState.LOOKUP,
  };
}
