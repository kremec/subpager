import { z } from "zod";

const path = z.string().min(1);

export const configSchema = z.object({
  receiverId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,62}$/)
    .default("main"),
  radio: z.object({
    frequencyHz: z.number().min(24_000_000).max(1_766_000_000),
    device: z.string().min(1),
    gain: z.union([z.literal("auto"), z.number().min(0).max(50)]),
    ppm: z.number().min(-100).max(100),
    rtlFmPath: path,
    multimonPath: path,
  }),
  clips: z.object({
    enabled: z.boolean(),
    directory: path,
    preSeconds: z.number().min(1).max(120),
    postSeconds: z.number().min(1).max(30),
  }),
  outbox: path,
  firebase: z.object({
    projectId: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
    serviceAccountPath: path,
  }),
});

export type Config = z.infer<typeof configSchema>;
export type RadioConfig = Config["radio"];
