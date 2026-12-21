import { Linking, Platform } from "react-native";

import { requireNativeModule } from "expo";
import Constants from "expo-constants";

import { z } from "zod";

const endpoint = process.env.EXPO_PUBLIC_UPDATE_URL;
export const updatesEnabled = Boolean(endpoint);

const buildSchema = z.object({
  build: z.int().positive(),
  url: z.url({ protocol: /^https$/ }),
});
const releaseSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  notes: z.string(),
  android: buildSchema,
  ios: buildSchema,
});
export interface Release {
  version: string;
  notes: string;
  url: string;
}

interface ApkInstaller {
  buildNumber: number;
  install(url: string): Promise<boolean>;
}

function installer() {
  return requireNativeModule<ApkInstaller>("ApkInstaller");
}

// A manual check can supersede an automatic one still running at startup.
let latestCheck = 0;

export async function checkForUpdate(): Promise<Release | undefined> {
  if (!endpoint) return;
  const check = ++latestCheck;
  const response = await fetch(endpoint, {
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error();
  const { version, notes, android, ios } = releaseSchema.parse(
    await response.json(),
  );
  if (check !== latestCheck) return;
  const latest = Platform.OS === "android" ? android : ios;
  const installed =
    Platform.OS === "android"
      ? installer().buildNumber
      : Number(Constants.platform?.ios?.buildNumber);
  if (!installed) throw new Error();
  if (latest.build > installed) return { version, notes, url: latest.url };
}

export async function installUpdate(url: string) {
  if (Platform.OS === "android") return installer().install(url);
  await Linking.openURL(
    `itms-services://?action=download-manifest&url=${encodeURIComponent(url)}`,
  );
  return true;
}
