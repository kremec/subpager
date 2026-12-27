import { createHash } from "node:crypto";

import type { SpinEvent } from "@shared/events";

export function hasNarrative(
  event: SpinEvent,
  municipalities?: ReadonlySet<string>,
): boolean {
  const description = event.description.trim();
  return (
    description !== "" &&
    description.toLowerCase() !== event.municipality?.trim().toLowerCase() &&
    !municipalities?.has(description.toLowerCase())
  );
}

export function spinRevision(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// Field order is part of the revision stored in checkedReports.
export function publicSpinEvent(event: SpinEvent): SpinEvent {
  const result: SpinEvent = {
    id: event.id,
    title: event.title,
    description: hasNarrative(event) ? event.description : "",
    eventAt: event.eventAt,
  };
  if (event.category !== undefined) result.category = event.category;
  if (event.municipality !== undefined)
    result.municipality = event.municipality;
  if (event.reportedAtLocal !== undefined)
    result.reportedAtLocal = event.reportedAtLocal;
  if (event.latitude !== undefined) result.latitude = event.latitude;
  if (event.longitude !== undefined) result.longitude = event.longitude;
  return result;
}
