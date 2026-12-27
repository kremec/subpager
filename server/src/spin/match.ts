import { logInfo } from "@/log";
import { requestOpenAI } from "@/openai";
import { spinDistanceMetres } from "@/spin/geocode";
import instructions from "@/spin/instructions.txt" with { type: "text" };
import type { SpinAddress } from "@/types/spin/address";
import { spinDecisionSchema, SpinLinkStatus } from "@/types/spin/decision";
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
  const elapsed = dispatch - Date.parse(event.eventAt);
  return (
    Math.abs(elapsed) <= dispatchWindowMs ||
    (!!event.description && elapsed >= 0)
  );
}

// A written report without coordinates can stand on its own.
export function requiresDistanceCheck(event: SpinEvent) {
  if (!event.description) return true;
  return event.latitude !== undefined && event.longitude !== undefined;
}

function conflictsWithAddress(event: SpinEvent, addresses: SpinAddress[]) {
  if (!addresses.length || !requiresDistanceCheck(event)) return false;

  // A narrative can corroborate an approximate location or staging address.
  const limit = event.description
    ? narrativeDistanceMetres
    : provisionalDistanceMetres;
  return addresses.every(
    (address) => spinDistanceMetres(event, address) > limit,
  );
}

export async function matchSpinEvent(
  pager: SpinPager,
  events: SpinEvent[],
  addresses: SpinAddress[],
  key: string,
  declined: ReadonlySet<string>,
) {
  const receivedAt = pager.receptions.at(-1)!.time;
  const dispatch = Date.parse(receivedAt);
  // A missing report blocks review. A proven distance conflict permits replacement.
  const { reviewEventId } = pager;
  if (reviewEventId && !events.some((event) => event.id === reviewEventId))
    return;
  const candidates = events.filter(
    (event) => !conflictsWithAddress(event, addresses),
  );
  const conflict =
    !!reviewEventId && !candidates.some((event) => event.id === reviewEventId);
  const currentLinkId = conflict ? undefined : reviewEventId;

  // Previously declined reports are for comparison only.
  const selectable = candidates.filter((event) => !declined.has(event.id));
  if (!selectable.length) return { invalid: conflict };

  const units = pager.receptions.map((row) => row.unitName).filter(Boolean);
  const unitName = [...new Set(units)].join(", ");
  const incidents = candidates.map((event) => {
    const minutes = (dispatch - Date.parse(event.eventAt)) / 60_000;
    const distancesMetres = addresses.map((address) =>
      Math.round(spinDistanceMetres(event, address)),
    );
    return {
      ...event,
      ...(declined.has(event.id) && { previouslyDeclined: true }),
      hasNarrative: !!event.description,
      minutesFromDispatch: Number(minutes.toFixed(2)),
      ...(addresses.length && { distancesMetres }),
    };
  });

  const proposal = await requestOpenAI({
    key,
    maxOutputTokens: 1024,
    instructions,
    name: "pager_spin_incident",
    schema: spinDecisionSchema(selectable, addresses.length, currentLinkId),
    data: {
      pager: {
        message: pager.content,
        receivedAt,
        location: pager.location ?? null,
        ...(unitName && { unitName }),
        ...(addresses.length && { verifiedAddressCandidates: addresses }),
      },
      currentLinkId: currentLinkId ?? null,
      incidents,
    },
  });

  const invalid =
    conflict || proposal.currentLinkStatus === SpinLinkStatus.INVALID;

  function validateChoice() {
    const chosen = selectable.find((event) => event.id === proposal.incidentId);
    if (!chosen) return;
    if (invalid && chosen.id === reviewEventId)
      throw new Error("Rejected SPIN link cannot be selected again");
    if (reviewEventId && chosen.id !== reviewEventId && !invalid) return;
    if (!chosen.description && !withinWindow(chosen, dispatch)) return;

    // A nearby namesake is not enough: the chosen address must fit.
    if (addresses.length > 1 && requiresDistanceCheck(chosen)) {
      if (proposal.addressIndex === null) return;
      const selected = addresses[proposal.addressIndex]!;
      if (conflictsWithAddress(chosen, [selected])) return;
    }
    return chosen;
  }

  const match = validateChoice();
  logInfo(
    `SPIN evidence for call ${pager.id}: addresses=${addresses.length}; proposed=${JSON.stringify(proposal)}; validated=${JSON.stringify({ incidentId: match?.id ?? null, invalid })}`,
  );
  return { match, invalid };
}
