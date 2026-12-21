import { Linking, Platform } from "react-native";

import { requireNativeModule } from "expo";
import Constants from "expo-constants";

import { z } from "zod";

const updateUrl = process.env.EXPO_PUBLIC_UPDATE_URL;

const artifact = z.object({
  build: z.int().positive(),
  url: z.url({ protocol: /^https$/ }),
});

const feed = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  android: artifact,
  ios: artifact,
});

interface ApkInstaller {
  buildNumber: number;
  install(url: string): Promise<boolean>;
}

export interface Release {
  version: string;
  install: () => Promise<boolean>;
}

export async function checkForUpdate(): Promise<Release | undefined> {
  if (!updateUrl) return;
  const res = await fetch(`${updateUrl}?t=${Date.now()}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error();
  const { version, android, ios } = feed.parse(await res.json());

  if (Platform.OS === "android") {
    const apk = requireNativeModule<ApkInstaller>("ApkInstaller");
    if (android.build > apk.buildNumber)
      return { version, install: () => apk.install(android.url) };
    return;
  }

  const installed = Number(Constants.platform?.ios?.buildNumber);
  if (!installed) throw new Error();
  if (ios.build <= installed) return;
  const url = `itms-services://?action=download-manifest&url=${encodeURIComponent(ios.url)}`;
  return { version, install: () => Linking.openURL(url).then(() => true) };
}
