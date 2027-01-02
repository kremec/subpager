import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { logInfo } from "@/log";
import { requestOpenAI } from "@/openai";
import { SPIN_MATCHING_HORIZON, spinCutoff } from "@/pager/event-job";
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

function withinWindow(eventAt: number, dispatch: number) {
  return Math.abs(dispatch - eventAt) <= dispatchWindowMs;
}

function* candidateReports(
  job: EventJob,
  catalog: SpinCatalog,
  skip?: ReadonlySet<string>,
) {
  const { reviewEventId } = job;
  // The listener's query cutoff is fixed, even while the clock advances.
  const since = spinCutoff();
  // Never replace a link without comparing it to the alternatives.
  if (reviewEventId) {
    const linked = catalog.reports.get(reviewEventId);
    if (!linked || linked.event.eventAt < since) return;
  }

  // Recover the reception time that set this job's deadline.
  const dispatch = job.expiresAt - SPIN_MATCHING_HORIZON;
  for (const entry of catalog.reports.values()) {
    const { event, hash } = entry;
    if (skip?.has(hash) || event.eventAt < since) continue;
    const eventAt = Date.parse(event.eventAt);
    // Only written reports can explain a follow-up after the usual window.
    if (
      event.id === reviewEventId ||
      withinWindow(eventAt, dispatch) ||
      (!job.initialDispatch && event.description && eventAt <= dispatch)
    )
      yield entry;
  }
}

export function hasNewReports(job: EventJob, catalog: SpinCatalog) {
  if (job.checkedRevision === catalog.revision) return false;
  const checked = new Set(job.checkedReports);
  return !candidateReports(job, catalog, checked).next().done;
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

export function revalidateReview(
  job: EventClaim,
  catalog: SpinCatalog,
  review: SpinMatch,
  expiresAt: number,
) {
  // A later reception can move the dispatch window without replacing the claim.
  if (expiresAt !== job.expiresAt) return;
  if (review.revision === catalog.revision) return review;

  // checkedReports also contains past evidence, so it can hide removals.
  const hashes = Array.from(candidateReports(job, catalog), ({ hash }) => hash);
  if (!isDeepStrictEqual(hashes, review.candidateHashes)) return;

  // If Firestore is ahead, suppress retries against the catalog we just checked.
  return { ...review, revision: catalog.revision };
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
  const candidateHashes: string[] = [];
  for (const { event, hash } of candidateReports(job, catalog)) {
    candidateHashes.push(hash);
    // Rejected links count as checked, but never go back to the model.
    if (!job.spinRejectedEventIds?.includes(event.id)) {
      // When reviewing a link, allow declined alternatives in case it is invalid.
      if (!reviewEventId && checked.has(hash)) declined.add(event.id);
      events.push(event);
    }
    checked.add(hash);
  }
  const review = {
    revision: catalog.revision,
    candidateHashes,
    checkedReports: [...checked],
  };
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
  const linked = events.find((event) => event.id === reviewEventId);
  const conflict = !!linked && !candidates.includes(linked);
  // Without a distance conflict, wait for the linked report's own narrative.
  if (linked && !conflict && !linked.description)
    return { ...review, invalid: false };
  const currentLinkId = conflict ? undefined : reviewEventId;

  // Previously declined reports are for comparison only.
  const selectable = candidates.filter((event) => !declined.has(event.id));
  if (!selectable.length) return { ...review, invalid: conflict };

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
    if (
      !chosen.description &&
      !withinWindow(Date.parse(chosen.eventAt), dispatch)
    )
      return;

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
  return { ...review, match, invalid };
}
