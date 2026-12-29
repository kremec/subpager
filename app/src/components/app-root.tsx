import { type FC } from "react";

import { Stack } from "expo-router";

import { GestureHandlerRootView } from "react-native-gesture-handler";

import { useAppBootstrap } from "@/bootstrap/use-app-bootstrap";
import { AppLoadingScreen } from "@/components/app-loading-screen";
import { Toast } from "@/components/ui/toast";
import { FeedProvider } from "@/feed/use-feed-items";
import { useNotificationResponse } from "@/notifications/use-notification-response";
import { useConnectionStore } from "@/stores/connection-store";
import { useTheme } from "@/theme/use-theme";

export const AppRoot: FC = () => {
  const { ready } = useAppBootstrap();
  const onboarded = useConnectionStore((state) => state.approved);
  const { colors, themeName } = useTheme();
  useNotificationResponse(onboarded);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      {!ready && <AppLoadingScreen />}
      {ready && (
        <FeedProvider>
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
        </FeedProvider>
      )}
      <Toast />
    </GestureHandlerRootView>
  );
};
