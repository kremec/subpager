import { AppState, Platform } from "react-native";

import * as Notifications from "expo-notifications";

import { shallow } from "zustand/shallow";

import { showErrorToast } from "@/components/ui/toast";
import { getPushRegistration } from "@/notifications/get-push-registration";
import { registerDevice } from "@/pager/firebase";
import { useConnectionStore } from "@/stores/connection-store";
import { t } from "@/translation/use-translation";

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
    const next = await getPushRegistration(requestCritical, devicePushToken);
    if (!current()) return;
    if (next.expoPushToken) requestCritical = false;
    if (shallow(useConnectionStore.getState().registration, next)) return;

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
