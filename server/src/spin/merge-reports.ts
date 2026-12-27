import { isDeepStrictEqual } from "node:util";

import { hasNarrative, publicSpinEvent, spinRevision } from "@/spin/event";
import type { StoredSpinEvent } from "@/types/spin/cache";
import type { SpinEvent } from "@shared/events";

// SPIN sometimes puts a town name in the narrative field. It can supply a
// missing municipality, but must never replace a written report.
export function normalizeReport<T extends SpinEvent>(
  event: T,
  municipalities: ReadonlySet<string>,
): T {
  const name = event.description.trim();
  if (municipalities.has(name.toLowerCase()))
    return {
      ...event,
      municipality: event.municipality || name,
      description: "",
    };
  if (!hasNarrative(event)) return { ...event, description: "" };
  return event;
}

export function mergeFeedItem(
  previous: StoredSpinEvent | undefined,
  item: SpinEvent,
  municipalities: ReadonlySet<string>,
  now: number,
): StoredSpinEvent | undefined {
  const rssRevision = spinRevision(item);
  if (previous?.rssRevision === rssRevision) return;

  const event = normalizeReport({ ...previous, ...item }, municipalities);
  if (event.description) event.descriptionAt = now;
  else event.description = previous?.description ?? "";

  return { ...event, rssRevision, nextDetailAt: now, observedAt: now };
}

interface DetailUpdate {
  id: string;
  eventAt: string;
  fields: Partial<SpinEvent>;
}

export function mergeDetail(
  previous: StoredSpinEvent | undefined,
  update: DetailUpdate,
  municipalities: ReadonlySet<string>,
  now: number,
) {
  const { id, eventAt, fields } = update;
  const incoming = {
    id,
    title: "SPIN",
    eventAt,
    ...previous,
    ...fields,
    description: fields.description ?? "",
  };
  const event = normalizeReport(incoming, municipalities);
  if (Object.keys(fields).length) event.observedAt = now;
  if (event.description) {
    event.descriptionAt = now;
    return event;
  }
  if (!previous?.description) return event;

  // The detail may identify a municipality the RSS catalog didn't know.
  const fallback = normalizeReport(
    { ...event, description: previous.description },
    municipalities,
  );
  if (!fallback.description) delete fallback.descriptionAt;
  return fallback;
}

export function mergePeerReport(
  local: StoredSpinEvent,
  published: SpinEvent,
  updatedAt: number,
  municipalities: ReadonlySet<string>,
) {
  const peer = normalizeReport(published, municipalities);
  const peerIsNewer = updatedAt > (local.observedAt ?? 0);

  // A newer peer can remove coordinates. Don't restore them from the cache.
  const source = peerIsNewer ? peer : { ...peer, ...local };
  const report = publicSpinEvent({ ...source, description: local.description });

  // Compare narratives separately, against the final municipality.
  const peerHasText = hasNarrative(
    { ...report, description: peer.description },
    municipalities,
  );
  const usePeerText =
    peerHasText &&
    (!report.description || updatedAt > (local.descriptionAt ?? 0));
  if (usePeerText) report.description = peer.description;

  const cached: StoredSpinEvent = {
    ...report,
    nextDetailAt: local.nextDetailAt,
    rssRevision: local.rssRevision,
    observedAt: peerIsNewer ? updatedAt : local.observedAt,
    descriptionAt: usePeerText ? updatedAt : local.descriptionAt,
  };
  return {
    cached,
    update: isDeepStrictEqual(report, published) ? undefined : report,
  };
}
