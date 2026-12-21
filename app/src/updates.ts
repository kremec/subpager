import { Linking, Platform } from "react-native";

import { requireNativeModule } from "expo";
import Constants from "expo-constants";

import { z } from "zod";

export const updateUrl: string | undefined =
  Constants.expoConfig?.extra?.updateUrl;

const feed = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  build: z.int().positive(),
  url: z.url({ protocol: /^https$/ }),
});

interface ApkInstaller {
  buildNumber: number;
  install(url: string): Promise<boolean>;
}

export interface Release {
  version: string;
  install: () => Promise<boolean>;
}

// A manual check takes precedence over a pending startup check.
let latestCheck = 0;

export async function checkForUpdate(): Promise<Release | undefined> {
  if (!updateUrl) return;
  const check = ++latestCheck;
  const res = await fetch(`${updateUrl}?t=${Date.now()}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error();
  const { version, build, url } = feed.parse(await res.json());
  if (check !== latestCheck) throw new Error("Superseded update check");

  if (Platform.OS === "android") {
    const apk = requireNativeModule<ApkInstaller>("ApkInstaller");
    if (build > apk.buildNumber)
      return { version, install: () => apk.install(url) };
    return;
  }

  const installed = Number(Constants.platform?.ios?.buildNumber);
  if (!installed) throw new Error();
  if (build <= installed) return;
  const installUrl = `itms-services://?action=download-manifest&url=${encodeURIComponent(url)}`;
  return {
    version,
    install: () => Linking.openURL(installUrl).then(() => true),
  };
}
