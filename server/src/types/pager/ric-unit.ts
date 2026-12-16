import { z } from "zod";
import { regions } from "@shared/event-filters";
import { ric } from "@/types/pager/page";

export const ricUnitSchema = z.object({
  ric,
  unitName: z.string().trim().min(1),
  region: z.enum(regions).optional(),
});

export type RicUnit = z.infer<typeof ricUnitSchema>;
