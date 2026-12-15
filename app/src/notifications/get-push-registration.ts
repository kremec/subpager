import { Platform } from "react-native";

import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";

import { t } from "@/translation/use-translation";
import type { PushRegistration } from "@/types/connection";

async function ensurePagerPermissions(requestCritical: boolean) {
  if (Platform.OS === "android")
    await Notifications.setNotificationChannelAsync("pager-alerts", {
      name: t("pagerAlerts"),
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
    });

  let permission = await Notifications.getPermissionsAsync();
  if (!permission.granted && permission.canAskAgain)
    permission = await Notifications.requestPermissionsAsync();

  // Ordinary alerts still work when the optional critical entitlement is denied.
  if (
    Platform.OS === "ios" &&
    requestCritical &&
    permission.granted &&
    !permission.ios?.allowsCriticalAlerts &&
    Constants.expoConfig?.ios?.entitlements?.[
      "com.apple.developer.usernotifications.critical-alerts"
    ]
  )
    return Notifications.requestPermissionsAsync({
      ios: { allowCriticalAlerts: true },
    }).catch(() => permission);

  return permission;
}

export async function getPushRegistration(
  requestCritical: boolean,
  devicePushToken?: Notifications.DevicePushToken,
): Promise<PushRegistration> {
  const permission = await ensurePagerPermissions(requestCritical);
  if (!permission.granted)
    return {
      expoPushToken: null,
      androidPagerRows: false,
      iosPagerAlerts: null,
    };

  const token = await Notifications.getExpoPushTokenAsync({ devicePushToken });
  const androidPagerRows =
    Platform.OS === "android" &&
    requireOptionalNativeModule("PagerNotifications") !== null;
  let iosPagerAlerts: PushRegistration["iosPagerAlerts"] = null;
  if (Platform.OS === "ios")
    iosPagerAlerts = permission.ios?.allowsCriticalAlerts
      ? "critical"
      : "time-sensitive";
  return { expoPushToken: token.data, androidPagerRows, iosPagerAlerts };
}
