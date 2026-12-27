import { logInfo } from "@/log";
import { requestOpenAI } from "@/openai";
import { hasNarrative } from "@/spin/event";
import { geocodeSpinAddress, spinDistanceMetres } from "@/spin/geocode";
import instructions from "@/spin/instructions.txt" with { type: "text" };
import type { SpinAddress } from "@/types/spin/address";
import {
  spinDecisionSchema,
  SpinLinkStatus,
  type SpinDecision,
} from "@/types/spin/decision";
import type { SpinPager } from "@/types/spin/pager";
import type { SpinEvent } from "@shared/events";

const dispatchWindowMs = 30 * 60_000;
const provisionalDistanceMetres = 300;
const narrativeDistanceMetres = 2_000;

function withinWindow(event: SpinEvent, dispatch: number) {
  return Math.abs(dispatch - Date.parse(event.eventAt)) <= dispatchWindowMs;
}

export function isSpinCandidate(
  event: SpinEvent,
  dispatch: number,
  currentId?: string,
) {
  // Always include the existing link for review. Only written reports
  // can explain a follow-up beyond the usual dispatch window.
  if (event.id === currentId) return true;
  if (hasNarrative(event) && Date.parse(event.eventAt) <= dispatch) return true;
  return withinWindow(event, dispatch);
}

// A written report without coordinates can stand on its own.
export function requiresDistanceCheck(event: SpinEvent) {
  if (!hasNarrative(event)) return true;
  return event.latitude !== undefined && event.longitude !== undefined;
}

function conflictsWithAddress(event: SpinEvent, addresses: SpinAddress[]) {
  if (!addresses.length || !requiresDistanceCheck(event)) return false;

  // A narrative can corroborate an approximate location or staging address.
  const limit = hasNarrative(event)
    ? narrativeDistanceMetres
    : provisionalDistanceMetres;
  return addresses.every(
    (address) => spinDistanceMetres(event, address) > limit,
  );
}

async function findCandidates(
  pager: SpinPager,
  events: SpinEvent[],
  dispatch: number,
  declined: ReadonlySet<string>,
) {
  const { location, reviewEventId, spinRejectedEventIds } = pager;
  const eligible = events.filter(
    (event) =>
      !spinRejectedEventIds?.includes(event.id) &&
      isSpinCandidate(event, dispatch, reviewEventId),
  );

  const needsLookup = eligible.some(
    (event) => !declined.has(event.id) && requiresDistanceCheck(event),
  );
  const points =
    location && needsLookup ? await geocodeSpinAddress(location) : [];
  // An empty result allows matching. Only a failed lookup defers reports.
  const lookupFailed = points === null;
  const addresses = points ?? [];

  let conflict = false;
  const candidates: SpinEvent[] = [];
  for (const event of eligible) {
    if (lookupFailed && requiresDistanceCheck(event)) continue;
    if (conflictsWithAddress(event, addresses)) {
      if (event.id === reviewEventId) conflict = true;
      continue;
    }
    candidates.push(event);
  }
  return { candidates, addresses, conflict, lookupFailed };
}

function pagerEvidence(
  pager: SpinPager,
  receivedAt: string,
  addresses: SpinAddress[],
) {
  const units = pager.receptions.map((row) => row.unitName).filter(Boolean);
  const unitName = [...new Set(units)].join(", ");
  return {
    message: pager.content,
    receivedAt,
    location: pager.location ?? null,
    ...(unitName && { unitName }),
    ...(addresses.length && { verifiedAddressCandidates: addresses }),
  };
}

function incidentEvidence(
  event: SpinEvent,
  dispatch: number,
  addresses: SpinAddress[],
  declined: ReadonlySet<string>,
) {
  const minutes = (dispatch - Date.parse(event.eventAt)) / 60_000;
  // Only round the distances shown to the model, never the validation inputs.
  const distancesMetres = addresses.map((address) =>
    Math.round(spinDistanceMetres(event, address)),
  );
  return {
    ...event,
    ...(declined.has(event.id) && { previouslyDeclined: true }),
    hasNarrative: hasNarrative(event),
    minutesFromDispatch: Number(minutes.toFixed(2)),
    ...(addresses.length && { distancesMetres }),
  };
}

interface ChoiceContext {
  selectable: SpinEvent[];
  addresses: SpinAddress[];
  dispatch: number;
  reviewEventId?: string;
  invalid: boolean;
}

function validateChoice(proposal: SpinDecision, context: ChoiceContext) {
  const { selectable, addresses, dispatch, reviewEventId, invalid } = context;
  const chosen = selectable.find((event) => event.id === proposal.incidentId);
  if (!chosen) return;
  if (invalid && chosen.id === reviewEventId)
    throw new Error("Rejected SPIN link cannot be selected again");
  if (reviewEventId && chosen.id !== reviewEventId && !invalid) return;
  if (!hasNarrative(chosen) && !withinWindow(chosen, dispatch)) return;

  // A nearby namesake is not enough: the chosen address must fit.
  if (addresses.length > 1 && requiresDistanceCheck(chosen)) {
    if (proposal.addressIndex === null) return;
    const selected = addresses[proposal.addressIndex]!;
    if (conflictsWithAddress(chosen, [selected])) return;
  }
  return chosen;
}

export async function matchSpinEvent(
  pager: SpinPager,
  events: SpinEvent[],
  key: string,
  declined: ReadonlySet<string>,
) {
  const receivedAt = pager.receptions.at(-1)!.time;
  const dispatch = Date.parse(receivedAt);
  const { candidates, addresses, conflict, lookupFailed } =
    await findCandidates(pager, events, dispatch, declined);

  // A proven distance conflict permits replacement. A missing report doesn't.
  const currentLinkId = conflict ? undefined : pager.reviewEventId;
  if (currentLinkId && !candidates.some((event) => event.id === currentLinkId))
    return { invalid: false, lookupFailed };

  // Previously declined reports are for comparison only.
  const selectable = candidates.filter((event) => !declined.has(event.id));
  if (!selectable.length) return { invalid: conflict, lookupFailed };

  const proposal = await requestOpenAI({
    key,
    maxOutputTokens: 1024,
    instructions,
    name: "pager_spin_incident",
    schema: spinDecisionSchema(selectable, addresses.length, currentLinkId),
    data: {
      pager: pagerEvidence(pager, receivedAt, addresses),
      currentLinkId: currentLinkId ?? null,
      incidents: candidates.map((event) =>
        incidentEvidence(event, dispatch, addresses, declined),
      ),
    },
  });

  const invalid =
    conflict || proposal.currentLinkStatus === SpinLinkStatus.INVALID;

  const match = validateChoice(proposal, {
    selectable,
    addresses,
    dispatch,
    reviewEventId: pager.reviewEventId,
    invalid,
  });
  logInfo(
    `SPIN evidence for call ${pager.id}: addresses=${addresses.length}; proposed=${JSON.stringify(proposal)}; validated=${JSON.stringify({ incidentId: match?.id ?? null, invalid })}`,
  );
  return { match, invalid, lookupFailed };
}
