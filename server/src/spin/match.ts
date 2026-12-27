import { spinDecisionSchema, SpinLinkStatus } from "@/types/spin/decision";
import type { SpinPager } from "@/types/spin/pager";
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
export function isSpinCandidate(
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
export function needsSpinAddress(event: SpinEvent) {
  return (
    !hasSpinReport(event) ||
    (event.latitude !== undefined && event.longitude !== undefined)
  );
}

export async function matchSpinEvent(
  pager: SpinPager,
  events: SpinEvent[],
  key: string,
  declined: ReadonlySet<string>,
) {
  const { reviewEventId } = pager;
  const receivedAt = pager.receptions.at(-1)!.time;
  const dispatch = Date.parse(receivedAt);
  const minutesFromDispatch = (event: SpinEvent) =>
    (dispatch - Date.parse(event.eventAt)) / 60_000;
  const eligible = events.filter(
    (event) =>
      !pager.spinRejectedEventIds?.includes(event.id) &&
      isSpinCandidate(event, dispatch, reviewEventId),
  );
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
