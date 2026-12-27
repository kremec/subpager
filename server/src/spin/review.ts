import { z } from "zod";

import { logInfo } from "@/log";
import { requestOpenAI } from "@/openai";
import { SPIN_MATCHING_HORIZON } from "@/pager/event-job";
import {
  geocodeSpinAddress,
  spinDistanceMetres,
  type SpinAddress,
} from "@/spin/geocode";
import instructions from "@/spin/instructions.txt" with { type: "text" };
import type { EventClaim, EventJob, SpinMatch } from "@/types/pager/event-job";
import type { SpinCatalog, SpinReport } from "@/types/spin/catalog";

const dispatchWindowMs = 30 * 60_000;
const provisionalDistanceMetres = 300;
const narrativeDistanceMetres = 2_000;

function withinWindow(event: SpinReport, dispatch: number) {
  return Math.abs(dispatch - Date.parse(event.eventAt)) <= dispatchWindowMs;
}

function candidateReports(job: EventJob, catalog: SpinCatalog) {
  const { reviewEventId } = job;
  const { reports } = catalog;
  // A receiver without the current link must leave alternatives unchecked for
  // a peer that has both reports.
  if (reviewEventId && !reports.some(({ event }) => event.id === reviewEventId))
    return [];

  // Recover the reception time that set this job's deadline.
  const dispatch = job.expiresAt - SPIN_MATCHING_HORIZON;
  // Only written reports can explain a follow-up after the usual window.
  return reports.filter(
    ({ event }) =>
      event.id === reviewEventId ||
      withinWindow(event, dispatch) ||
      (event.description && Date.parse(event.eventAt) <= dispatch),
  );
}

export function hasNewReports(job: EventJob, catalog: SpinCatalog) {
  if (job.checkedRevision === catalog.revision) return false;
  const checked = new Set(job.checkedReports);
  return candidateReports(job, catalog).some(({ hash }) => !checked.has(hash));
}

function conflictsWithAddress(event: SpinReport, addresses: SpinAddress[]) {
  if (!addresses.length) return false;
  // A narrative can corroborate an approximate location or staging address.
  const limit = event.description
    ? narrativeDistanceMetres
    : provisionalDistanceMetres;
  return addresses.every(
    (address) => spinDistanceMetres(event, address) > limit,
  );
}

function decisionSchema(
  selectable: SpinReport[],
  addressCount: number,
  currentLinkId?: string,
) {
  const addressIndex = addressCount
    ? z
        .int()
        .min(0)
        .max(addressCount - 1)
        .nullable()
    : z.null();
  return z.object({
    incidentId: z.enum(selectable.map((event) => event.id)).nullable(),
    addressIndex,
    currentLinkStatus: currentLinkId
      ? z.enum(["valid", "invalid", "uncertain"])
      : z.enum(["absent"]),
  });
}

export async function reviewReports(
  job: EventClaim,
  catalog: SpinCatalog,
  key: string,
): Promise<SpinMatch> {
  const { id, content, receptions, location, reviewEventId } = job;
  const checked = new Set(job.checkedReports);
  const declined = new Set<string>();
  const events: SpinReport[] = [];
  for (const { event, hash } of candidateReports(job, catalog)) {
    // Rejected links count as checked, but never go back to the model.
    checked.add(hash);
    if (job.spinRejectedEventIds?.includes(event.id)) continue;
    // When reviewing a link, allow declined alternatives in case it is invalid.
    if (!reviewEventId && job.checkedReports?.includes(hash))
      declined.add(event.id);
    events.push(event);
  }
  const review = { revision: catalog.revision, checkedReports: [...checked] };
  const addresses =
    location && events.length > declined.size
      ? await geocodeSpinAddress(location)
      : [];

  const receivedAt = receptions.at(-1)!.time;
  const dispatch = Date.parse(receivedAt);
  const candidates = events.filter(
    (event) => !conflictsWithAddress(event, addresses),
  );
  // A proven distance conflict permits replacing the current link.
  const conflict =
    !!reviewEventId &&
    events.length > 0 &&
    !candidates.some((event) => event.id === reviewEventId);
  const currentLinkId = conflict ? undefined : reviewEventId;

  // Previously declined reports are for comparison only.
  const selectable = candidates.filter((event) => !declined.has(event.id));
  if (!selectable.length) return { invalid: conflict, ...review };

  const units = receptions.map((row) => row.unitName).filter(Boolean);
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
    schema: decisionSchema(selectable, addresses.length, currentLinkId),
    data: {
      pager: {
        message: content,
        receivedAt,
        location: location ?? null,
        ...(unitName && { unitName }),
        ...(addresses.length && { verifiedAddressCandidates: addresses }),
      },
      currentLinkId: currentLinkId ?? null,
      incidents,
    },
  });

  const invalid = conflict || proposal.currentLinkStatus === "invalid";

  function validateChoice() {
    const chosen = selectable.find((event) => event.id === proposal.incidentId);
    if (!chosen) return;
    if (invalid && chosen.id === reviewEventId)
      throw new Error("Rejected SPIN link cannot be selected again");
    if (reviewEventId && chosen.id !== reviewEventId && !invalid) return;
    if (!chosen.description && !withinWindow(chosen, dispatch)) return;

    // A nearby namesake is not enough: the chosen address must fit.
    if (addresses.length > 1) {
      if (proposal.addressIndex === null) return;
      const selected = addresses[proposal.addressIndex]!;
      if (conflictsWithAddress(chosen, [selected])) return;
    }
    return chosen;
  }

  const match = validateChoice();
  logInfo(
    `SPIN evidence for call ${id}: addresses=${addresses.length}; proposed=${JSON.stringify(proposal)}; validated=${JSON.stringify({ incidentId: match?.id ?? null, invalid })}`,
  );
  return { match, invalid, ...review };
}
