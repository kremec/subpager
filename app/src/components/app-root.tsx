import { type FC, useEffect } from "react";

import * as Notifications from "expo-notifications";
import { router, Stack } from "expo-router";

import { GestureHandlerRootView } from "react-native-gesture-handler";

import { useAppBootstrap } from "@/bootstrap/use-app-bootstrap";
import { AppLoadingScreen } from "@/components/app-loading-screen";
import { Toast } from "@/components/ui/toast";
import { useConnectionStore } from "@/stores/connection-store";
import { useTheme } from "@/theme/use-theme";

export const AppRoot: FC = () => {
  const { ready } = useAppBootstrap();
  const onboarded = useConnectionStore((state) => state.approved);
  const { colors, themeName } = useTheme();
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    if (!onboarded || !response) return;
    router.replace("/");
    Notifications.clearLastNotificationResponse();
  }, [onboarded, response]);

  if (!ready) {
    return <AppLoadingScreen />;
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <Stack
        screenOptions={{
          headerShown: false,
          orientation: "portrait",
          statusBarStyle: themeName === "dark" ? "light" : "dark",
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Protected guard={onboarded}>
          <Stack.Screen name="index" />
          <Stack.Screen name="search" />
        </Stack.Protected>
        <Stack.Protected guard={!onboarded}>
          <Stack.Screen name="onboarding" />
        </Stack.Protected>
      </Stack>
      <Toast />
    </GestureHandlerRootView>
  );
};
