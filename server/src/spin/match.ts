import { spinDecisionSchema } from "@/types/spin/decision";
import {
  EventJobState,
  type EventJob,
  type EventClaim,
  type SpinMatch,
} from "@/types/pager/event-job";
import { SPIN_MATCHING_HORIZON } from "@/spin";
import type { SpinSync } from "@/spin/sync";
import type { SpinEvent } from "@shared/events";
import { requestOpenAI } from "@/openai";
import { logInfo } from "@/log";
import { hasSpinReport } from "@/spin/feed";
import { geocodeSpinAddress, spinDistanceMetres } from "@/spin/geocode";
import instructions from "@/spin/instructions.txt" with { type: "text" };

// Only a written report can precede the provisional window.
function inWindow(delta: number, hasNarrative: boolean) {
  return Math.abs(delta) <= 30 * 60_000 || (hasNarrative && delta >= 0);
}

function reportTiming(job: EventJob, event: SpinEvent) {
  const at = Date.parse(event.eventAt);
  const hasNarrative = hasSpinReport(event);
  const current = event.id === job.reviewEventId;
  const due =
    current ||
    inWindow(job.expiresAt - SPIN_MATCHING_HORIZON - at, hasNarrative);
  return { at, hasNarrative, current, due };
}

// Only written reports can stand alone without coordinates. A narrative
// can also corroborate a nearby staging address rather than the incident site.
function distanceLimit(event: SpinEvent, hasNarrative: boolean) {
  if (!hasNarrative) return 300;
  if (event.latitude !== undefined && event.longitude !== undefined)
    return 2_000;
}

export function hasNewReports(job: EventJob, catalog: SpinSync) {
  if (
    job.state === EventJobState.WAITING &&
    job.checkedRevision === catalog.revision
  )
    return false;
  const checked = new Set(job.checkedReports);
  return catalog.reports.some(
    ({ event, hash }) => !checked.has(hash) && reportTiming(job, event).due,
  );
}

export async function matchSpinEvent(
  pager: EventClaim,
  { reports, revision }: SpinSync,
  key: string,
): Promise<SpinMatch> {
  const { reviewEventId, location } = pager;
  const receivedAt = pager.receptions.at(-1)!.time;
  const dispatch = Date.parse(receivedAt);
  const checked = new Set(pager.checkedReports);
  const pending = [];
  const candidates = [];
  for (const { event, hash } of reports) {
    const { at, current, due, hasNarrative } = reportTiming(pager, event);
    const limit = distanceLimit(event, hasNarrative);
    const seen = checked.has(hash);
    // Rejected IDs count as checked, but never go to the model.
    if (due && !seen) pending.push({ hash, limit });
    if (pager.spinRejectedEventIds?.includes(event.id)) continue;
    // The latest reception may differ from the job's original dispatch.
    const delta = dispatch - at;
    const inTime = inWindow(delta, hasNarrative);
    if (!current && !inTime) continue;
    const declined = !reviewEventId && seen;
    candidates.push({ event, delta, hasNarrative, declined, limit, inTime });
  }

  const lookup = candidates.some(({ declined, limit }) => !declined && limit);
  const points = location && lookup ? await geocodeSpinAddress(location) : [];
  const addresses = points ?? [];
  // A failed lookup must leave reports requiring verification unchecked.
  for (const { hash, limit } of pending)
    if (points || !limit) checked.add(hash);

  let conflict = false;
  const incidents = [];
  const selectable = [];
  for (const candidate of candidates) {
    const { event, limit, declined, hasNarrative } = candidate;
    if (!points && limit) continue;
    // Keep unrounded distances for validation, including the chosen namesake.
    const distances = addresses.map((address) =>
      spinDistanceMetres(event, address),
    );
    if (
      limit &&
      distances.length &&
      distances.every((distance) => distance > limit)
    ) {
      if (event.id === reviewEventId) conflict = true;
      continue;
    }
    incidents.push({
      ...event,
      ...(declined && { previouslyDeclined: true }),
      hasNarrative,
      minutesFromDispatch: Number((candidate.delta / 60_000).toFixed(2)),
      ...(distances.length && { distancesMetres: distances.map(Math.round) }),
    });
    const stale = !hasNarrative && !candidate.inTime;
    if (!declined) selectable.push({ event, limit, distances, stale });
  }

  const result = {
    revision,
    checkedReports: [...checked],
    deferred: points === null && pager.state !== EventJobState.LOOKUP,
  };
  const currentLinkId = conflict ? undefined : reviewEventId;
  const ids = selectable.map(({ event }) => event.id);
  // Without the current report, a review can neither confirm nor replace it.
  if (!ids.length || (currentLinkId && !ids.includes(currentLinkId)))
    return { ...result, invalid: conflict };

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
        location: location ?? null,
        ...(unitName && { unitName }),
        ...(addresses.length && { verifiedAddressCandidates: addresses }),
      },
      currentLinkId: currentLinkId ?? null,
      incidents,
    },
    name: "pager_spin_incident",
    schema: spinDecisionSchema(ids, addresses.length, currentLinkId),
  });
  const chosen = selectable.find(({ event }) => event.id === value.incidentId);
  const invalid = conflict || value.currentLinkStatus === "invalid";
  if (invalid && chosen && chosen.event.id === reviewEventId)
    throw new Error("Rejected SPIN link cannot be selected again");
  let match = chosen?.event;
  if (currentLinkId && match?.id !== currentLinkId && !invalid)
    match = undefined;
  else if (chosen?.stale) match = undefined;
  else if (
    chosen?.limit &&
    addresses.length > 1 &&
    (value.addressIndex === null ||
      chosen.distances[value.addressIndex]! > chosen.limit)
  )
    match = undefined;
  logInfo(
    `SPIN evidence for call ${pager.id}: addresses=${addresses.length}; proposed=${JSON.stringify(value)}; validated=${JSON.stringify({ incidentId: match?.id ?? null, invalid })}`,
  );
  return { ...result, match, invalid };
}
