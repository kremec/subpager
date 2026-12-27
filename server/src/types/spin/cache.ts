import { z } from "zod";
import type { SpinEvent } from "@shared/events";

export const storedSpinEvent = z.object({
  id: z.string().regex(/^\d+$/),
  title: z.string(),
  description: z.string(),
  eventAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  municipality: z.string().optional(),
  category: z.string().optional(),
  reportedAtLocal: z.string().optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  // Next detail check in epoch milliseconds. Zero ends scheduled checks.
  nextDetailAt: z.number(),
  // Hash of the parsed RSS item before merging details or peer corrections.
  rssRevision: z.string().optional(),
  // Last observation of event fields, including corrections from a peer.
  observedAt: z.number().optional(),
  // Last narrative update. A newer location can arrive without new text.
  descriptionAt: z.number().optional(),
}) satisfies z.ZodType<SpinEvent>;

export type StoredSpinEvent = z.infer<typeof storedSpinEvent>;

export const storedNotice = z.object({
  id: z.string().regex(/^[1-9]\d*$/),
  expiresAt: z.number(),
});

export type NoticeResult = "available" | "empty" | "failed";

export interface SpinNotice {
  due: number;
  attempts: number;
  expiresAt: number;
}
