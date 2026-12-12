import { type FC } from "react";

import { Stack } from "expo-router";

import { GestureHandlerRootView } from "react-native-gesture-handler";

import { useAppBootstrap } from "@/bootstrap/use-app-bootstrap";
import { AppLoadingScreen } from "@/components/app-loading-screen";
import { Button } from "@/components/ui/button";
import { Screen } from "@/components/ui/screen";
import { Toast } from "@/components/ui/toast";
import { useNotifications } from "@/notifications/use-notifications";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";

export const AppRoot: FC = () => {
  const { ready, uid, approved, error, retry } = useAppBootstrap();
  const { colors, themeName } = useTheme();
  useNotifications();

  const failed = !!error && !uid;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      {!ready && <AppLoadingScreen />}
      {ready && failed && (
        <Screen>
          <Button onPress={retry}>{t("retry")}</Button>
        </Screen>
      )}
      {ready && !failed && (
        <Stack
          screenOptions={{
            headerShown: false,
            orientation: "portrait",
            statusBarStyle: themeName === "dark" ? "light" : "dark",
            contentStyle: { backgroundColor: colors.background },
          }}
        >
          <Stack.Screen name="index" />
          <Stack.Protected guard={approved}>
            <Stack.Screen name="search" />
          </Stack.Protected>
        </Stack>
      )}
      <Toast />
    </GestureHandlerRootView>
  );
};
