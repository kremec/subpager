import { z } from "zod";

import { preferencesSchema } from "@/types/settings";

export const registrationSchema = z.object({
  expoPushToken: z.string().nullable().catch(null),
  androidPagerRows: z.boolean().catch(false),
  iosPagerAlerts: z.enum(["critical", "time-sensitive"]).nullable().catch(null),
});

export type PushRegistration = z.infer<typeof registrationSchema>;

export const connectionSchema = z.object({
  uid: z.string().nullable().default(null),
  approved: z.boolean().default(false),
  preferences: preferencesSchema.default(preferencesSchema.parse({})),
  registration: registrationSchema.optional(),
  error: z.string().nullable().default(null),
  attempt: z.number().default(0),
});
