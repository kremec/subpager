import { z } from "zod";

import { preferencesSchema } from "@/types/settings";

export const registrationSchema = z.object({
  expoPushToken: z.string().nullable().catch(null),
  androidPagerRows: z.union([z.boolean(), z.literal("all")]).catch(false),
});

export type PushRegistration = z.infer<typeof registrationSchema>;

export const connectionSchema = z.object({
  uid: z.string().nullable().default(null),
  approved: z.boolean().default(false),
  preferences: preferencesSchema.default(preferencesSchema.parse({})),
  registration: registrationSchema.optional(),
  failed: z.boolean().default(false),
  attempt: z.number().default(0),
});
