import { AppState, Platform } from "react-native";

import * as Notifications from "expo-notifications";

import { shallow } from "zustand/shallow";

import { showErrorToast } from "@/components/ui/toast";
import {
  ensurePushPermission,
  getPushRegistration,
} from "@/notifications/get-push-registration";
import { registerDevice } from "@/pager/firebase";
import { useConnectionStore } from "@/stores/connection-store";
import { t } from "@/translation/use-translation";
import type { PushRegistration } from "@/types/connection";

interface TokenEcho {
  token: Notifications.DevicePushToken;
  registration: PushRegistration;
}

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
  let synchronization: Promise<TokenEcho | void> = Promise.resolve();
  let firstEvent: Notifications.DevicePushToken | undefined;
  const { hasAccess } = useConnectionStore.getState();
  const current = () => active && hasAccess(uid);

  if (Platform.OS === "ios")
    void Notifications.setNotificationCategoryAsync("pager-units", []).catch(
      () => {
        if (current()) showErrorToast(t("notificationsExpandFailed"));
      },
    );

  async function synchronize(
    token?: Notifications.DevicePushToken,
    echo?: TokenEcho | void,
  ) {
    if (!current()) return;
    const granted = await ensurePushPermission();
    if (!current()) return;
    if (
      granted &&
      echo &&
      token === echo.token &&
      shallow(useConnectionStore.getState().registration, echo.registration)
    )
      return;

    const lookup = granted && !token;
    if (lookup) {
      firstEvent = undefined;
      token = await Notifications.getDevicePushTokenAsync();
    }
    const next = await getPushRegistration(granted ? token : undefined);
    if (!current()) return;
    if (!shallow(useConnectionStore.getState().registration, next)) {
      await registerDevice(uid, next);
      if (current()) useConnectionStore.setState({ registration: next });
    }
    if (
      lookup &&
      token &&
      (token.type === "ios" || token.type === "android") &&
      token.data &&
      firstEvent?.type === token.type &&
      firstEvent.data === token.data
    )
      return { token: firstEvent, registration: next };
  }

  // Expo also emits the requested native token. Pass a successful match
  // only to that exact event if it's next in the queue.
  function register(token?: Notifications.DevicePushToken) {
    firstEvent ??= token;
    synchronization = synchronization
      .then((echo) => synchronize(token, echo))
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
