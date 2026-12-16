import type { PagerReception } from "@shared/events";
import { z } from "zod";

export enum PageType {
  ALPHA = "alpha",
  NUMERIC = "numeric",
  TONE = "tone",
}

export const ric = z.int().min(0).max(2_097_151);
const pageFunction = z.int().min(0).max(3);

export const decoderLine = z.object({
  demod_name: z.literal("POCSAG1200"),
  address: ric,
  function: pageFunction,
  alpha: z.string().optional().catch(undefined),
  numeric: z.string().optional().catch(undefined),
});

export const page = z.object({
  receivedAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  ric,
  function: pageFunction,
  type: z.enum(PageType),
  content: z.string(),
});

export type Page = z.infer<typeof page>;
export type PageBody = Pick<Page, "type" | "function" | "content">;

export const receptionSchema = page.extend({
  sourceId: z
    .string()
    .regex(
      /^(?:[A-Za-z0-9]{20}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i,
    ),
});

export type Reception = z.infer<typeof receptionSchema>;

export interface PagerEvent extends PageBody {
  receptions: PagerReception[];
}
