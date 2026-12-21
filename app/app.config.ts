/// <reference types="node" />

import { existsSync, readFileSync } from "node:fs";

import { supportedLocales } from "./plugins/localization.js";

const IS_DEV = process.env.APP_VARIANT === "development";
const appId = IS_DEV ? "com.subbyte.subpager.dev" : "com.subbyte.subpager";
const projectId = "0f53fe8f-bb64-4106-bb76-86ac5139e53e";
// EAS uploads this public client file, so use the same contents on both machines.
const googleServicesFile = existsSync("./google-services.json")
  ? "./google-services.json"
  : (process.env.GOOGLE_SERVICES_JSON ?? "./google-services.json");
interface GoogleServices {
  project_info: { project_id: string; project_number: string };
  client: {
    client_info: {
      mobilesdk_app_id: string;
      android_client_info: { package_name: string };
    };
    api_key: { current_key: string }[];
  }[];
}
const googleServices = existsSync(googleServicesFile)
  ? (JSON.parse(readFileSync(googleServicesFile, "utf8")) as GoogleServices)
  : null;
const firebaseClient = googleServices?.client.find(
  (client) => client.client_info.android_client_info.package_name === appId,
);
// These are public client identifiers, never a service-account credential.
const firebase =
  firebaseClient && googleServices
    ? {
        apiKey: firebaseClient.api_key[0]?.current_key,
        projectId: googleServices.project_info.project_id,
        appId: firebaseClient.client_info.mobilesdk_app_id,
        messagingSenderId: googleServices.project_info.project_number,
      }
    : null;

const platform = process.env.EAS_BUILD_PLATFORM;
const updateUrl =
  platform === "ios"
    ? process.env.IOS_UPDATE_URL
    : platform === "android"
      ? process.env.ANDROID_UPDATE_URL
      : undefined;

if (process.env.EAS_BUILD_PROFILE === "production") {
  const feed =
    /^https:\/\/subpager-[a-z0-9]+\.expo\.app\/(android|ios)-[a-f0-9]{32}\.json$/;
  if (!updateUrl || feed.exec(updateUrl)?.[1] !== platform)
    throw new Error("Invalid platform update URL");
}

export default {
  name: IS_DEV ? "subpager (DEV)" : "subpager",
  slug: "subpager",
  version: "0.1.1",
  orientation: "portrait",
  icon: "./assets/icon.png",
  scheme: "subpager",
  userInterfaceStyle: "automatic",
  ios: {
    bundleIdentifier: appId,
    entitlements: {
      "com.apple.developer.usernotifications.time-sensitive": true,
    },
    infoPlist: {
      NSUserNotificationUsageDescription:
        "Subpager sends pager alerts for your selected dispatch regions.",
    },
  },
  android: {
    package: appId,
    permissions: ["android.permission.REQUEST_INSTALL_PACKAGES"],
    googleServicesFile,
    predictiveBackGestureEnabled: false,
    blockedPermissions: [
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
    ],
  },
  plugins: [
    "expo-router",
    "expo-notifications",
    "./plugins/pager-notifications-ios",
    "expo-sqlite",
    ["expo-localization", { supportedLocales }],
    ["expo-build-properties", { android: { usePrecompiledHeaders: true } }],
    [
      "expo-splash-screen",
      {
        backgroundColor: "#F7F7F5",
        image: "./assets/splash-icon.png",
        imageWidth: 76,
        dark: { backgroundColor: "#111110" },
      },
    ],
    ["expo-dev-client", { addGeneratedScheme: IS_DEV }],
  ],
  experiments: {
    inlineModules: { watchedDirectories: ["src/modules"] },
    typedRoutes: true,
    reactCompiler: true,
  },
  extra: { eas: { projectId }, firebase, updateUrl },
};
