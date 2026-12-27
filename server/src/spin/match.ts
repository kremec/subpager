import { spinDecisionSchema, SpinLinkStatus } from "@/types/spin/decision";
import {
  EventJobState,
  type EventJob,
  type EventClaim,
  type SpinMatch,
} from "@/types/pager/event-job";
import { SPIN_MATCHING_HORIZON } from "@/spin";
import type { SpinReport } from "@/types/spin/catalog";
import type { SpinSync } from "@/spin/sync";
import type { SpinEvent } from "@shared/events";
import { requestOpenAI } from "@/openai";
import { logInfo } from "@/log";
import { hasSpinReport } from "@/spin/feed";
import { geocodeSpinAddress, spinDistanceMetres } from "@/spin/geocode";
import instructions from "@/spin/instructions.txt" with { type: "text" };

// SPIN coordinates are approximate. Allow more room for a corroborating
// narrative, for example when the pager specifies a staging address.
const partialDistanceMetres = 300;
const narrativeDistanceMetres = 2_000;
function withinWindow(event: SpinEvent, dispatch: number) {
  return Math.abs(dispatch - Date.parse(event.eventAt)) <= 30 * 60_000;
}

// Always retain the current link for review, even outside the provisional window.
function isSpinCandidate(
  event: SpinEvent,
  dispatch: number,
  currentId?: string,
) {
  return (
    event.id === currentId ||
    (hasSpinReport(event) && Date.parse(event.eventAt) <= dispatch) ||
    withinWindow(event, dispatch)
  );
}

// Only written reports can stand on their own without coordinates.
function needsSpinAddress(event: SpinEvent) {
  return (
    !hasSpinReport(event) ||
    (event.latitude !== undefined && event.longitude !== undefined)
  );
}

export function hasNewReports(job: EventJob, catalog: SpinSync) {
  if (
    job.state === EventJobState.WAITING &&
    job.checkedRevision === catalog.revision
  )
    return false;
  const checked = new Set(job.checkedReports);
  const dispatch = job.expiresAt - SPIN_MATCHING_HORIZON;
  return catalog.reports.some(
    ({ event, hash }) =>
      !checked.has(hash) && isSpinCandidate(event, dispatch, job.reviewEventId),
  );
}

export async function matchSpinEvent(
  pager: EventClaim,
  catalog: SpinSync,
  key: string,
): Promise<SpinMatch> {
  const { reports, revision } = catalog;
  const checked = new Set(pager.checkedReports);
  const decision = await decide(pager, reports, checked, key);
  // Don't mark a report checked when a failed address lookup excluded it.
  const dispatch = pager.expiresAt - SPIN_MATCHING_HORIZON;
  for (const { event, hash } of reports) {
    if (decision.deferred && needsSpinAddress(event)) continue;
    if (isSpinCandidate(event, dispatch, pager.reviewEventId))
      checked.add(hash);
  }
  return {
    ...decision,
    revision,
    deferred: decision.deferred && pager.state !== EventJobState.LOOKUP,
    checkedReports: [...checked],
  };
}

async function decide(
  pager: EventClaim,
  reports: SpinReport[],
  checked: ReadonlySet<string>,
  key: string,
) {
  const { reviewEventId } = pager;
  const declined = new Set<string>();
  const eligible: SpinEvent[] = [];
  const receivedAt = pager.receptions.at(-1)!.time;
  const dispatch = Date.parse(receivedAt);
  for (const { event, hash } of reports) {
    if (
      pager.spinRejectedEventIds?.includes(event.id) ||
      !isSpinCandidate(event, dispatch, pager.reviewEventId)
    )
      continue;
    eligible.push(event);
    // Declined reports remain available for comparison. Reviews can replace a bad link.
    if (!pager.reviewEventId && checked.has(hash)) declined.add(event.id);
  }

  const minutesFromDispatch = (event: SpinEvent) =>
    (dispatch - Date.parse(event.eventAt)) / 60_000;
  const points =
    pager.location &&
    eligible.some((event) => !declined.has(event.id) && needsSpinAddress(event))
      ? await geocodeSpinAddress(pager.location)
      : [];
  const deferred = points === null;
  const addresses = points ?? [];

  // Missing coordinates aren't a contradiction. A known distant report
  // cannot be selected, even if it is the existing link under review.
  const distant = (event: SpinEvent, selected = addresses) => {
    if (!selected.length || !needsSpinAddress(event)) return false;
    const limit = hasSpinReport(event)
      ? narrativeDistanceMetres
      : partialDistanceMetres;
    return selected.every((point) => spinDistanceMetres(event, point) > limit);
  };
  const conflict = eligible.some(
    (event) => event.id === reviewEventId && distant(event),
  );
  const currentLinkId = conflict ? undefined : reviewEventId;
  const candidates = eligible.filter((event) =>
    deferred ? !needsSpinAddress(event) : !distant(event),
  );
  // Without the current report, a review can neither confirm nor replace it.
  if (currentLinkId && !candidates.some((event) => event.id === currentLinkId))
    return { invalid: false, deferred };
  const selectable = candidates.filter((event) => !declined.has(event.id));
  if (!selectable.length) return { invalid: conflict, deferred };
  const units = pager.receptions.map((row) => row.unitName).filter(Boolean);
  const unitName = [...new Set(units)].join(", ");
  const value = await requestOpenAI({
    key,
    maxOutputTokens: 1024,
    instructions,
    data: {
      pager: {
        message: pager.content,
        receivedAt,
        location: pager.location ?? null,
        ...(unitName && { unitName }),
        ...(addresses.length && { verifiedAddressCandidates: addresses }),
      },
      currentLinkId: currentLinkId ?? null,
      incidents: candidates.map((event) => ({
        ...event,
        ...(declined.has(event.id) && { previouslyDeclined: true }),
        hasNarrative: hasSpinReport(event),
        minutesFromDispatch: Number(minutesFromDispatch(event).toFixed(2)),
        ...(addresses.length && {
          distancesMetres: addresses.map((address) =>
            Math.round(spinDistanceMetres(event, address)),
          ),
        }),
      })),
    },
    name: "pager_spin_incident",
    schema: spinDecisionSchema(selectable, addresses.length, currentLinkId),
  });
  const chosen = selectable.find((event) => event.id === value.incidentId);

  const invalid =
    conflict || value.currentLinkStatus === SpinLinkStatus.INVALID;
  if (invalid && chosen && chosen.id === reviewEventId)
    throw new Error("Rejected SPIN link cannot be selected again");
  let match = chosen;
  if (currentLinkId && chosen?.id !== currentLinkId && !invalid)
    match = undefined;
  else if (chosen && !hasSpinReport(chosen) && !withinWindow(chosen, dispatch))
    match = undefined;
  else if (chosen && addresses.length > 1 && needsSpinAddress(chosen)) {
    // A nearby namesake is not enough: the chosen address must fit.
    if (
      value.addressIndex === null ||
      distant(chosen, [addresses[value.addressIndex]!])
    )
      match = undefined;
  }
  logInfo(
    `SPIN evidence for call ${pager.id}: addresses=${addresses.length}; proposed=${JSON.stringify(value)}; validated=${JSON.stringify({ incidentId: match?.id ?? null, invalid })}`,
  );
  return { match, invalid, deferred };
}
