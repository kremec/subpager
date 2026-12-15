import { AppState, Platform } from "react-native";

import { requireOptionalNativeModule } from "expo";
import * as Notifications from "expo-notifications";

import { showErrorToast } from "@/components/ui/toast";
import { ensurePagerPermissions } from "@/notifications/ensure-pager-permissions";
import { registerDevice } from "@/pager/firebase";
import { useConnectionStore } from "@/stores/connection-store";
import { t } from "@/translation/use-translation";
import type { PushRegistration } from "@/types/connection";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

export function clearNotifications() {
  void Notifications.dismissAllNotificationsAsync().catch(() =>
    showErrorToast(t("notificationsClearFailed")),
  );
  Notifications.clearLastNotificationResponse();
}

export function startNotificationLifecycle(uid: string) {
  let active = true;
  let requestCritical = true;
  let synchronization = Promise.resolve();
  const { hasAccess } = useConnectionStore.getState();
  const current = () => active && hasAccess(uid);

  if (Platform.OS === "ios")
    void Notifications.setNotificationCategoryAsync("pager-units", []).catch(
      () => {
        if (current()) showErrorToast(t("notificationsExpandFailed"));
      },
    );

  async function synchronize(devicePushToken?: Notifications.DevicePushToken) {
    if (!current()) return;
    const permission = await ensurePagerPermissions(requestCritical);
    if (!current()) return;
    if (permission.granted) requestCritical = false;
    const expoPushToken = permission.granted
      ? (await Notifications.getExpoPushTokenAsync({ devicePushToken })).data
      : null;

    const { registration } = useConnectionStore.getState();
    if (!current() || !registration) return;
    const androidPagerRows =
      !!expoPushToken &&
      Platform.OS === "android" &&
      requireOptionalNativeModule("PagerNotifications") !== null;
    let iosPagerAlerts: PushRegistration["iosPagerAlerts"] = null;
    if (expoPushToken && Platform.OS === "ios")
      iosPagerAlerts = permission.ios?.allowsCriticalAlerts
        ? "critical"
        : "time-sensitive";
    if (
      registration.expoPushToken === expoPushToken &&
      registration.androidPagerRows === androidPagerRows &&
      registration.iosPagerAlerts === iosPagerAlerts
    )
      return;

    const next = { expoPushToken, androidPagerRows, iosPagerAlerts };
    await registerDevice(uid, next);
    if (current()) useConnectionStore.setState({ registration: next });
  }

  // Forward rotated tokens directly: fetching a native token here can emit another event.
  function register(token?: Notifications.DevicePushToken) {
    synchronization = synchronization
      .then(() => synchronize(token))
      .catch((error) => {
        if (current())
          showErrorToast(
            error instanceof Error
              ? error.message
              : t("pushRegistrationFailed"),
          );
      });
  }

  register();
  const app = AppState.addEventListener("change", (state) => {
    if (state === "active") register();
  });
  const tokens = Notifications.addPushTokenListener(register);
  return () => {
    active = false;
    app.remove();
    tokens.remove();
  };
}
