import { useEffect } from "react";
import { AppState, Platform } from "react-native";

import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";

import { showErrorToast } from "@/components/ui/toast";
import { type PushRegistration, registerDevice } from "@/pager/firebase";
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

export function useNotifications() {
  const uid = useConnectionStore((state) =>
    state.approved ? state.uid : null,
  );
  const serverTokenKnown = useConnectionStore(
    (state) => state.registration !== undefined,
  );
  const router = useRouter();
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (!uid || !response) return;
    router.replace("/");
    void Notifications.clearLastNotificationResponseAsync().catch(() =>
      showErrorToast(t("notificationsClearFailed")),
    );
  }, [uid, response, router]);

  useEffect(() => {
    if (!uid || !serverTokenKnown) return;
    const activeUid = uid;
    const { getPushRegistration, confirmPushRegistration } =
      useConnectionStore.getState();
    const supportsAndroidRows =
      Platform.OS === "android" &&
      requireOptionalNativeModule("PagerNotifications") !== null;
    let cancelled = false;
    let running = false;
    let pending = false;
    let requestedCriticalAlerts = false;
    let categoryRegistered = false;
    let pendingDeviceToken: Notifications.DevicePushToken | undefined;
    async function saveToken(expoPushToken: string | null, critical = false) {
      const current = getPushRegistration(activeUid);
      if (!current) return;
      const androidPagerRows = !!expoPushToken && supportsAndroidRows;
      let iosPagerAlerts: PushRegistration["iosPagerAlerts"] = null;
      if (expoPushToken && Platform.OS === "ios")
        iosPagerAlerts = critical ? "critical" : "time-sensitive";
      if (
        current.expoPushToken === expoPushToken &&
        current.androidPagerRows === androidPagerRows &&
        current.iosPagerAlerts === iosPagerAlerts
      )
        return;
      const registration = { expoPushToken, androidPagerRows, iosPagerAlerts };
      await registerDevice(activeUid, registration);
      confirmPushRegistration(activeUid, registration);
    }
    async function updateRegistration(
      devicePushToken?: Notifications.DevicePushToken,
    ) {
      if (Platform.OS === "android")
        await Notifications.setNotificationChannelAsync("pager-alerts", {
          name: t("pagerAlerts"),
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 250, 250, 250],
        });
      let permission = await Notifications.getPermissionsAsync();
      if (!permission.granted && permission.canAskAgain)
        permission = await Notifications.requestPermissionsAsync();
      if (cancelled) return;
      if (!permission.granted) return saveToken(null);
      // Request the optional entitlement separately so ordinary alerts still work.
      if (
        Platform.OS === "ios" &&
        !requestedCriticalAlerts &&
        !permission.ios?.allowsCriticalAlerts &&
        Constants.expoConfig?.ios?.entitlements?.[
          "com.apple.developer.usernotifications.critical-alerts"
        ]
      ) {
        requestedCriticalAlerts = true;
        permission = await Notifications.requestPermissionsAsync({
          ios: { allowCriticalAlerts: true },
        }).catch(() => permission);
        if (cancelled) return;
      }
      if (Platform.OS === "ios" && !categoryRegistered) {
        try {
          await Notifications.setNotificationCategoryAsync("pager-units", []);
          categoryRegistered = true;
        } catch {
          if (!cancelled) showErrorToast(t("notificationsExpandFailed"));
        }
        if (cancelled) return;
      }
      const projectId: string | undefined =
        Constants.expoConfig?.extra?.eas?.projectId ??
        Constants.easConfig?.projectId;
      if (!projectId) throw new Error(t("notificationsBuildRequired"));
      const expoPushToken = (
        await Notifications.getExpoPushTokenAsync({
          projectId,
          devicePushToken,
        })
      ).data;
      if (cancelled) return;
      await saveToken(
        expoPushToken,
        permission.ios?.allowsCriticalAlerts === true,
      );
    }
    function register(devicePushToken?: Notifications.DevicePushToken) {
      if (cancelled) return;
      if (running) {
        pending = true;
        if (devicePushToken) pendingDeviceToken = devicePushToken;
        return;
      }
      running = true;
      void updateRegistration(devicePushToken)
        .catch((error) => {
          if (cancelled) return;
          showErrorToast(
            error instanceof Error
              ? error.message
              : t("pushRegistrationFailed"),
          );
        })
        .finally(() => {
          running = false;
          if (pending) {
            pending = false;
            const nextToken = pendingDeviceToken;
            pendingDeviceToken = undefined;
            register(nextToken);
          }
        });
    }
    register();
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") register();
    });
    const tokenChanged = Notifications.addPushTokenListener((token) => {
      // Fetching the native token here would emit another token event.
      register(token);
    });
    return () => {
      cancelled = true;
      appState.remove();
      tokenChanged.remove();
    };
  }, [uid, serverTokenKnown]);
}
