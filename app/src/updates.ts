import { Linking } from "react-native";

import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import { File, Paths } from "expo-file-system";

import { z } from "zod";

interface ApkInstaller {
  buildNumber: number;
  requestPermission(): Promise<boolean>;
  install(uri: string): Promise<void>;
}

const apk = requireOptionalNativeModule<ApkInstaller>("ApkInstaller");
const build = apk?.buildNumber ?? Number(Constants.platform?.ios?.buildNumber);
const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const artifact = z.object({
  build: z.int().positive(),
  url: z.url({ protocol: /^https$/ }),
});
const feed = z.object({ version, android: artifact, ios: artifact });

async function checkForUpdate() {
  const url = process.env.EXPO_PUBLIC_UPDATE_URL;
  if (!url || !build) return;

  const signal = AbortSignal.timeout(15000);
  const res = await fetch(`${url}?t=${Date.now()}`, { signal });
  if (!res.ok) return;
  const { version, android, ios } = feed.parse(await res.json());
  const latest = apk ? android : ios;
  if (latest.build > build) return { version, url: latest.url };
}

export const availableUpdate = checkForUpdate().catch(() => undefined);

export async function installUpdate(url: string) {
  if (!apk) {
    const prefix = "itms-services://?action=download-manifest&url=";
    await Linking.openURL(prefix + encodeURIComponent(url));
    return true;
  }
  if (!(await apk.requestPermission())) return false;
  const file = new File(Paths.cache, "update.apk");
  await File.downloadFileAsync(url, file, { idempotent: true });
  await apk.install(file.uri);
  return true;
}
