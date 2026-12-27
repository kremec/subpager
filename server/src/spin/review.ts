import { geocodeSpinAddress } from "@/spin/geocode";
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

  const needsLookup = events.some(
    (event) => !declined.has(event.id) && requiresDistanceCheck(event),
  );
  const addresses =
    job.location && needsLookup ? await geocodeSpinAddress(job.location) : [];

  // Only a failed lookup defers a distance check. An empty result allows matching.
  const available = (event: SpinEvent) =>
    addresses !== null || !requiresDistanceCheck(event);
  const review = await matchSpinEvent(
    job,
    events.filter(available),
    addresses ?? [],
    key,
    declined,
  );

  // A blocked link means the model saw no alternatives either.
  const blocked = !review && addresses === null;
  if (!blocked) {
    for (const { event, hash } of reports) {
      if (available(event)) checked.add(hash);
    }
  }

  return {
    match: review?.match,
    invalid: review?.invalid ?? false,
    revision,
    checkedReports: [...checked],
    // After one retry, wait for the catalog to change.
    retryLookup: addresses === null && job.state !== EventJobState.LOOKUP,
  };
}
