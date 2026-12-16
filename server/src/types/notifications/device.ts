import { regions, withoutUnknownRegion } from "@shared/event-filters";
import { z } from "zod";

export enum IosPagerAlerts {
  CRITICAL = "critical",
  TIME_SENSITIVE = "time-sensitive",
}

export const deviceSchema = z.object({
  approved: z.literal(true),
  expoPushToken: z.string().min(1),
  disabledRegions: z
    .array(z.enum(regions))
    .transform(withoutUnknownRegion)
    .default([]),
  showTestEvents: z.boolean().optional(),
  showVajaEvents: z.boolean().optional(),
  maintainer: z.boolean().catch(false),
  androidPagerRows: z.boolean().catch(false),
  iosPagerAlerts: z.enum(IosPagerAlerts).nullable().catch(null),
});

export type Device = z.infer<typeof deviceSchema>;
