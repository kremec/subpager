import { z } from "zod";
import { regions } from "@shared/event-filters";
import { ric } from "@/types/pager/page";

export const unitDetails = z.object({
  unitName: z.string().trim().min(1),
  region: z.enum(regions),
});

export const ricUnitSchema = unitDetails.extend({ ric });
export type RicUnit = z.infer<typeof ricUnitSchema>;
