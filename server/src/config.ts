import { mkdir, writeFile } from "node:fs/promises";
import { configSchema, type Config } from "@/types/config";
import { dirname, resolve } from "node:path";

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

export async function loadConfig(
  path = process.env.SUBPAGER_CONFIG ?? "./config.json",
): Promise<Config> {
  const file = resolve(path);
  if (!(await Bun.file(file).exists()))
    throw new Error(`Config not found: ${file}. Run bun run init.`);
  const config = configSchema.parse(await Bun.file(file).json());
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
