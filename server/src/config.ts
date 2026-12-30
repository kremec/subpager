import { dirname, resolve } from "node:path";
import { z } from "zod";

const configPath = resolve(process.env.SUBPAGER_CONFIG ?? "./config.json");

const text = z.string().min(1);
const path = text.transform((value) => resolve(dirname(configPath), value));
// A name without a slash is looked up in PATH.
const executable = z.union([text.regex(/^[^/]+$/), path]);
const tuner =
  process.env.SUBPAGER_USB_RECOVERY === "1"
    ? "./bin/rtl_fm-recover"
    : "/usr/bin/rtl_fm";

const configSchema = z.object({
  receiverId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/),
  radio: z
    .object({
      frequencyHz: z
        .number()
        .min(24_000_000)
        .max(1_766_000_000)
        .default(173_250_000),
      device: text.default("0"),
      gain: z
        .union([z.literal("auto"), z.number().min(0).max(50)])
        .default("auto"),
      ppm: z.number().min(-100).max(100).default(0),
      rtlFmPath: executable.prefault(tuner),
      multimonPath: executable.prefault("/usr/local/bin/multimon-ng-1.6.1"),
    })
    .prefault({}),
  outbox: path.prefault("./data/outbox"),
  firebase: z
    .object({
      serviceAccountPath: path.prefault("./receiver-service-account.json"),
    })
    .prefault({}),
});

export type Config = z.output<typeof configSchema>;

export async function loadConfig(): Promise<Config> {
  const config = await Bun.file(configPath).json();
  // Only legacy full configs could omit the ID. Never default an empty file to main.
  if (
    config?.radio &&
    config.outbox &&
    config.firebase &&
    config.receiverId === undefined
  )
    config.receiverId = "main";
  return configSchema.parse(config);
}
