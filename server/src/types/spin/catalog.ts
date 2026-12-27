import { z } from "zod";
import type { SpinEvent } from "@shared/events";

// Parsing drops other fields and fixes the key order, which is part of the hash
// stored in checkedReports.
export const spinReport = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  eventAt: z.string(),
  category: z.string(),
  municipality: z.string(),
  reportedAtLocal: z.string(),
  latitude: z.number(),
  longitude: z.number(),
}) satisfies z.ZodType<SpinEvent>;

export type SpinReport = z.infer<typeof spinReport>;

export const cachedReport = spinReport.extend({ observedAt: z.number() });
export type CachedReport = z.infer<typeof cachedReport>;

export const storedNotice = z.object({ id: z.string(), expiresAt: z.number() });

export interface CatalogEntry {
  event: SpinReport;
  hash: string;
}

export interface SpinCatalog {
  readonly reports: readonly CatalogEntry[];
  readonly revision: string;
}
