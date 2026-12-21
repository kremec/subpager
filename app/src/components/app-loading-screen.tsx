import { type FC } from "react";
import { ActivityIndicator, View } from "react-native";

import { AppUpdates } from "@/components/app-updates";
import { Button } from "@/components/ui/button";
import { Typography } from "@/components/ui/typography";
import { useConnectionStore } from "@/stores/connection-store";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";

export const AppLoadingScreen: FC = () => {
  const theme = useTheme();
  const retry = useConnectionStore((state) =>
    state.failed ? state.retry : undefined,
  );

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: theme.colors.background,
        justifyContent: "center",
        alignItems: "center",
        gap: theme.spacing.md,
      }}
    >
      {!retry && <ActivityIndicator color={theme.colors.accent} />}
      <Typography variant="bodySmall">
        {retry ? t("connectionFailed") : t("loading")}
      </Typography>
      {retry && <Button onPress={retry}>{t("retryConnection")}</Button>}
      {retry && <AppUpdates />}
    </View>
  );
};
