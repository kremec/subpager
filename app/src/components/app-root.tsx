import { type FC } from "react";

import { Stack } from "expo-router";

import { GestureHandlerRootView } from "react-native-gesture-handler";

import { useAppBootstrap } from "@/bootstrap/use-app-bootstrap";
import { AppLoadingScreen } from "@/components/app-loading-screen";
import { Button } from "@/components/ui/button";
import { Screen } from "@/components/ui/screen";
import { useNotifications } from "@/notifications/use-notifications";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";

export const AppRoot: FC = () => {
  const { ready, uid, error, retry } = useAppBootstrap();
  const { colors, themeName } = useTheme();
  useNotifications();

  if (!ready) {
    return <AppLoadingScreen />;
  }
  if (error && !uid)
    return (
      <Screen>
        <Button onPress={retry}>{t("retry")}</Button>
      </Screen>
    );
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
        <Stack.Screen name="index" />
        <Stack.Screen name="search" />
        {__DEV__ && (
          <Stack.Screen
            name="spin-preview"
            options={{
              title: t("spinPreview"),
              headerShown: true,
              headerStyle: { backgroundColor: colors.background },
              headerTintColor: colors.text,
            }}
          />
        )}
      </Stack>
    </GestureHandlerRootView>
  );
};
