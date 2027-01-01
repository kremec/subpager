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

export type ObservedReport = SpinReport & { observedAt: number };

export interface CatalogEntry {
  event: SpinReport;
  hash: string;
}

export interface SpinCatalog {
  readonly reports: ReadonlyMap<string, CatalogEntry>;
  readonly revision: string;
}
