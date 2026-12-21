import { Linking, Platform } from "react-native";

import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import { File, Paths } from "expo-file-system";

import { z } from "zod";

interface ApkInstaller {
  buildNumber: number;
  requestPermission(): Promise<boolean>;
  install(uri: string): Promise<void>;
}

const isIOS = Platform.OS === "ios";
const apkInstaller = requireOptionalNativeModule<ApkInstaller>("ApkInstaller");

const artifactSchema = z.object({
  build: z.int().positive(),
  url: z.url({ protocol: /^https$/ }),
});
const releaseSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  notes: z.string().trim().catch(""),
  android: artifactSchema,
  ios: artifactSchema,
});

async function checkForUpdate() {
  const feedUrl = process.env.EXPO_PUBLIC_UPDATE_URL;
  const installedBuild = isIOS
    ? Number(Constants.platform?.ios?.buildNumber)
    : apkInstaller?.buildNumber;
  if (!feedUrl || !installedBuild) return;

  const response = await fetch(`${feedUrl}?t=${Date.now()}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return;

  const release = releaseSchema.parse(await response.json());
  const { build, url } = isIOS ? release.ios : release.android;
  if (build <= installedBuild) return;
  return { version: release.version, notes: release.notes, url };
}

export const availableUpdate = checkForUpdate().catch(() => undefined);

export async function installUpdate(url: string) {
  if (isIOS) {
    const prefix = "itms-services://?action=download-manifest&url=";
    await Linking.openURL(prefix + encodeURIComponent(url));
    return true;
  }

  if (!apkInstaller) throw new Error("APK installer unavailable");
  const allowed = await apkInstaller.requestPermission();
  if (!allowed) return false;

  const file = new File(Paths.cache, "update.apk");
  await File.downloadFileAsync(url, file, { idempotent: true });
  await apkInstaller.install(file.uri);
  return true;
}
