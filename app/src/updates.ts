import { Linking, Platform } from "react-native";

import { requireNativeModule } from "expo";
import Constants from "expo-constants";
import Storage from "expo-sqlite/kv-store";

import { z } from "zod";

const endpoint = process.env.EXPO_PUBLIC_UPDATE_URL?.replace(/\/+$/, "");
export const updatesEnabled =
  endpoint?.startsWith("https://") ||
  (__DEV__ && /^http:\/\/127\.0\.0\.1(:\d+)?$/.test(endpoint ?? ""));
const inviteKey = "updates.invite";

const releaseSchema = z.object({
  build: z.int().positive(),
  version: z.string(),
  notes: z.string(),
  url: z.url({ protocol: /^https$/ }),
});
export type Release = z.infer<typeof releaseSchema>;

interface ApkInstaller {
  buildNumber: number;
  install(url: string): Promise<boolean>;
}

function installer() {
  return requireNativeModule<ApkInstaller>("ApkInstaller");
}

export function savedInvite() {
  return Storage.getItemSync(inviteKey);
}

// A manual check can supersede an automatic one still running at startup.
let latestCheck = 0;

export async function checkForUpdate(invite: string) {
  const check = ++latestCheck;
  const response = await fetch(`${endpoint}/latest/${Platform.OS}`, {
    headers: { Authorization: `Bearer ${invite}` },
    signal: AbortSignal.timeout(15000),
  });
  const latest = response.ok
    ? releaseSchema.parse(await response.json())
    : null;
  if (check !== latestCheck) throw new Error();
  if (response.status === 401) {
    if (invite === savedInvite()) Storage.removeItemSync(inviteKey);
    return "updateInvalidCode";
  }
  if (!latest) throw new Error();
  const installed =
    Platform.OS === "android"
      ? installer().buildNumber
      : Number(Constants.platform?.ios?.buildNumber);
  if (!installed) throw new Error();
  if (invite !== savedInvite()) Storage.setItemSync(inviteKey, invite);
  return latest.build > installed ? latest : "updateCurrent";
}

export async function installUpdate(url: string) {
  if (Platform.OS === "android") return installer().install(url);
  await Linking.openURL(
    `itms-services://?action=download-manifest&url=${encodeURIComponent(url)}`,
  );
  return true;
}
