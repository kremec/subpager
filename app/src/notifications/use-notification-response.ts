import { useEffect } from "react";

import * as Notifications from "expo-notifications";
import { router } from "expo-router";

export function useNotificationResponse(enabled: boolean) {
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (!enabled || !response) return;
    // Close Search first so replacing the feed doesn't leave a second copy.
    router.dismissTo("/");
    router.replace("/");
    Notifications.clearLastNotificationResponse();
  }, [enabled, response]);
}
