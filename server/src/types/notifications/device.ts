import { regions } from "@shared/event-filters";
import { z } from "zod";

export const deviceSchema = z.object({
  approved: z.literal(true),
  expoPushToken: z.string().min(1),
  disabledRegions: z.array(z.enum(regions)).default([]),
  showTestEvents: z.boolean().optional(),
  showVajaEvents: z.boolean().optional(),
  maintainer: z.boolean().catch(false),
  androidPagerRows: z.boolean().catch(false),
  // Older iOS builds can still register "critical".
  iosPagerAlerts: z.enum(["time-sensitive", "critical"]).nullable().catch(null),
});

export type Device = z.infer<typeof deviceSchema>;
