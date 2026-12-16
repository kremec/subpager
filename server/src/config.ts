import { mkdir, writeFile } from "node:fs/promises";
import { isObject } from "@/validation";
import type { RadioConfig } from "@/radio/decoder";
import type { ClipConfig } from "@/radio";
import { dirname, resolve } from "node:path";

export interface Config {
  receiverId: string;
  radio: RadioConfig;
  clips: ClipConfig;
  outbox: string;
  firebase: { projectId: string; serviceAccountPath: string };
}

const defaultConfig: Config = {
  receiverId: "main",
  radio: {
    frequencyHz: 173250000,
    device: "0",
    gain: "auto",
    ppm: 0,
    rtlFmPath: "rtl_fm",
    multimonPath: resolve(import.meta.dir, "../bin/multimon-ng-1.6.1"),
  },
  clips: {
    enabled: true,
    directory: "./data/clips",
    preSeconds: 8,
    postSeconds: 4,
  },
  outbox: "./data/outbox",
  firebase: {
    projectId: "your-firebase-project",
    serviceAccountPath: "./receiver-service-account.json",
  },
};

function numberIn(value: unknown, min: number, max: number) {
  return typeof value === "number" && value >= min && value <= max;
}

function nonempty(value: unknown) {
  return typeof value === "string" && value.length > 0;
}

function validateConfig(value: unknown): asserts value is Config {
  if (
    !isObject(value) ||
    !isObject(value.radio) ||
    !isObject(value.clips) ||
    !isObject(value.firebase)
  ) {
    throw new Error(
      "Config requires radio, clips, outbox and firebase. Run bun run init for an example.",
    );
  }
  const { radio, clips, firebase } = value;
  if (value.receiverId === undefined)
    value.receiverId = defaultConfig.receiverId;
  if (
    typeof value.receiverId !== "string" ||
    !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(value.receiverId)
  )
    throw new Error(
      "receiverId must be a lowercase identifier, e.g. main or east-1",
    );
  if (
    typeof firebase.projectId !== "string" ||
    !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(firebase.projectId) ||
    !nonempty(firebase.serviceAccountPath)
  )
    throw new Error("Firebase requires projectId and serviceAccountPath");
  if (
    !numberIn(radio.frequencyHz, 24000000, 1766000000) ||
    !nonempty(radio.device) ||
    (radio.gain !== "auto" && !numberIn(radio.gain, 0, 50)) ||
    !numberIn(radio.ppm, -100, 100) ||
    !nonempty(radio.rtlFmPath) ||
    !nonempty(radio.multimonPath) ||
    typeof clips.enabled !== "boolean" ||
    !nonempty(clips.directory) ||
    !numberIn(clips.preSeconds, 1, 120) ||
    !numberIn(clips.postSeconds, 1, 30) ||
    !nonempty(value.outbox)
  ) {
    throw new Error(
      "Invalid config values. Compare with the generated example; gain must be auto or 0–50 dB.",
    );
  }
}

export async function loadConfig(
  path = process.env.SUBPAGER_CONFIG ?? "./config.json",
): Promise<Config> {
  const file = resolve(path);
  if (!(await Bun.file(file).exists()))
    throw new Error(`Config not found: ${file}. Run bun run init.`);
  const config: unknown = await Bun.file(file).json();
  validateConfig(config);
  const directory = dirname(file);
  config.outbox = resolve(directory, config.outbox);
  config.clips.directory = resolve(directory, config.clips.directory);
  config.firebase.serviceAccountPath = resolve(
    directory,
    config.firebase.serviceAccountPath,
  );
  for (const key of ["rtlFmPath", "multimonPath"] as const) {
    if (config.radio[key].includes("/"))
      config.radio[key] = resolve(directory, config.radio[key]);
  }
  return config;
}

export async function initConfig(
  path = process.env.SUBPAGER_CONFIG ?? "./config.json",
) {
  const file = resolve(path);
  await mkdir(dirname(file), { recursive: true });
  try {
    await writeFile(file, `${JSON.stringify(defaultConfig, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(`Refusing to overwrite ${file}`);
    throw error;
  }
  return file;
}
