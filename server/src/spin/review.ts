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
import type { CatalogEntry, SpinCatalog } from "@/types/spin/catalog";

export function hasNewReports(job: EventJob, catalog: SpinCatalog) {
  if (
    job.state === EventJobState.WAITING &&
    job.checkedRevision === catalog.revision
  )
    return false;

  const checked = new Set(job.checkedReports);
  const dispatch = dispatchTime(job);
  return catalog.reports.some(
    ({ event, hash }) =>
      !checked.has(hash) && isSpinCandidate(event, dispatch, job.reviewEventId),
  );
}

// Track the claimed job's window, even if a later reception moves the
// dispatch time used as model evidence. Rejected links still count as checked.
function checkedHashes(
  job: EventJob,
  reports: readonly CatalogEntry[],
  lookupFailed: boolean,
) {
  const checked = new Set(job.checkedReports);
  const dispatch = dispatchTime(job);
  for (const { event, hash } of reports) {
    if (lookupFailed && requiresDistanceCheck(event)) continue;
    if (isSpinCandidate(event, dispatch, job.reviewEventId)) checked.add(hash);
  }
  return [...checked];
}

export async function reviewReports(
  job: EventClaim,
  catalog: SpinCatalog,
  key: string,
): Promise<SpinMatch> {
  const { reports, revision } = catalog;
  // A new incident isn't new evidence for a previously declined report.
  // When reviewing a link, allow alternatives in case that link is invalid.
  const declined = new Set<string>();
  if (!job.reviewEventId) {
    const checked = new Set(job.checkedReports);
    for (const { event, hash } of reports) {
      if (checked.has(hash)) declined.add(event.id);
    }
  }

  const events = reports.map(({ event }) => event);
  const { match, invalid, lookupFailed } = await matchSpinEvent(
    job,
    events,
    key,
    declined,
  );
  return {
    match,
    invalid,
    revision,
    checkedReports: checkedHashes(job, reports, lookupFailed),
    // After one retry, wait for the catalog to change.
    retryLookup: lookupFailed && job.state !== EventJobState.LOOKUP,
  };
}
