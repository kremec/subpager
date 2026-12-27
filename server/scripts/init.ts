import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { configPath, type ConfigFile } from "@/config";

const config: ConfigFile = {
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
  firebase: { serviceAccountPath: "./receiver-service-account.json" },
};

await mkdir(dirname(configPath), { recursive: true });
await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, {
  flag: "wx",
  mode: 0o600,
});
console.log(configPath);
