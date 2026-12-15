import { z } from "zod";

import { type Region, regions } from "@shared/message-filters";

export const preferencesSchema = z.object({
  showTestMessages: z.boolean().catch(true),
  showVajaMessages: z.boolean().catch(true),
  disabledRegions: z.array(z.enum(regions)).catch([]),
});

export const settingsSchema = z.object({
  approval: z
    .object({ uid: z.string(), preferences: preferencesSchema })
    .nullable()
    .default(null),
});

export type Preferences = z.infer<typeof preferencesSchema>;
export type Settings = z.infer<typeof settingsSchema>;

export type MessagePreference =
  | "showTestMessages"
  | "showVajaMessages"
  | Region
  | "allRegions";
