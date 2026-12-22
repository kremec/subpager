import { Platform } from "react-native";

import { requireOptionalNativeModule } from "expo";
import * as Notifications from "expo-notifications";

import { t } from "@/translation/use-translation";
import { registrationSchema, type PushRegistration } from "@/types/connection";

export async function getPushRegistration(
  devicePushToken?: Notifications.DevicePushToken,
): Promise<PushRegistration> {
  const android = Platform.OS === "android";
  if (android)
    await Notifications.setNotificationChannelAsync("pager-alerts", {
      name: t("pagerAlerts"),
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
    });

  let permission = await Notifications.getPermissionsAsync();
  if (!permission.granted && permission.canAskAgain)
    permission = await Notifications.requestPermissionsAsync();
  if (!permission.granted) return registrationSchema.parse({});

  const token = await Notifications.getExpoPushTokenAsync({ devicePushToken });
  const renderer = android
    ? requireOptionalNativeModule<{ supportsFirstAlert?: boolean }>(
        "PagerNotifications",
      )
    : null;
  return {
    expoPushToken: token.data,
    androidPagerRows: renderer?.supportsFirstAlert ? "all" : renderer !== null,
  };
}
