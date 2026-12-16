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
  nextDetailAt: z.number(),
  rssRevision: z.string().optional(),
  observedAt: z.number().optional(),
  descriptionAt: z.number().optional(),
}) satisfies z.ZodType<SpinEvent>;

export type StoredSpinEvent = z.infer<typeof storedSpinEvent>;

export const storedNotice = z.object({
  id: z.string().regex(/^[1-9]\d*$/),
  expiresAt: z.number(),
});

export interface SpinNotice {
  due: number;
  attempts: number;
  expiresAt: number;
}
