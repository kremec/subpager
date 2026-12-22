import { regions } from "@shared/event-filters";
import { z } from "zod";

export const deviceSchema = z.object({
  approved: z.literal(true),
  expoPushToken: z.string().min(1),
  disabledRegions: z.array(z.enum(regions)).default([]),
  showTestEvents: z.boolean().optional(),
  showVajaEvents: z.boolean().optional(),
  maintainer: z.boolean().catch(false),
  androidPagerRows: z.union([z.boolean(), z.literal("all")]).catch(false),
});

export type Device = z.infer<typeof deviceSchema>;
