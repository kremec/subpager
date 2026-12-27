import { dirname, resolve } from "node:path";
import { z } from "zod";

export const configPath = resolve(
  process.env.SUBPAGER_CONFIG ?? "./config.json",
);

const text = z.string().min(1);
const path = text.transform((value) => resolve(dirname(configPath), value));
// A name without a slash is looked up in PATH.
const executable = z.union([text.regex(/^[^/]+$/), path]);

const configSchema = z.object({
  receiverId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,62}$/)
    .default("main"),
  radio: z.object({
    frequencyHz: z.number().min(24_000_000).max(1_766_000_000),
    device: text,
    gain: z.union([z.literal("auto"), z.number().min(0).max(50)]),
    ppm: z.number().min(-100).max(100),
    rtlFmPath: executable,
    multimonPath: executable,
  }),
  clips: z.object({
    enabled: z.boolean(),
    directory: path,
    preSeconds: z.number().min(1).max(120),
    postSeconds: z.number().min(1).max(30),
  }),
  outbox: path,
  firebase: z.object({ serviceAccountPath: path }),
});

export type ConfigFile = z.input<typeof configSchema>;
export type Config = z.output<typeof configSchema>;

export async function loadConfig(): Promise<Config> {
  return configSchema.parse(await Bun.file(configPath).json());
}
