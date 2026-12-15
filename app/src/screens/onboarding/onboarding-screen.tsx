import { type FC, useEffect } from "react";
import { ScrollView, View } from "react-native";

import { DeviceIdentity } from "@/components/device-identity";
import { Button } from "@/components/ui/button";
import { Screen } from "@/components/ui/screen";
import { Typography } from "@/components/ui/typography";
import { useConnectionStore } from "@/stores/connection-store";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";

interface OnboardingScreenProps {
  onContinue: () => void;
}

export const OnboardingScreen: FC<OnboardingScreenProps> = (props) => {
  const { onContinue } = props;
  const uid = useConnectionStore((state) => state.uid);
  const error = useConnectionStore((state) => state.error);
  const retry = useConnectionStore((state) => state.retry);
  const theme = useTheme();

  useEffect(() => {
    return useConnectionStore.subscribe((state, previous) => {
      if (state.approved && !previous.approved) onContinue();
    });
  }, [onContinue]);

  return (
    <Screen
      style={{
        paddingTop: theme.spacing.lg,
        paddingBottom: theme.spacing.lg,
        gap: 0,
      }}
    >
      <View
        style={{ flex: 1, width: "100%", maxWidth: 420, alignSelf: "center" }}
      >
        <Typography variant="title">{t("appName")}</Typography>
        <ScrollView
          showsVerticalScrollIndicator={false}
          style={{ flex: 1 }}
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: "center",
            paddingVertical: theme.spacing.xxl,
            gap: theme.spacing.xl,
          }}
        >
          <View style={{ gap: theme.spacing.sm }}>
            <Typography variant="display" style={{ letterSpacing: -0.5 }}>
              {t("onboardingTitle")}
            </Typography>
            <Typography color={theme.colors.textSecondary}>
              {error ?? t("onboardingDescription")}
            </Typography>
          </View>
          {!!uid && <DeviceIdentity />}
          {error && <Button onPress={retry}>{t("retryConnection")}</Button>}
        </ScrollView>
      </View>
    </Screen>
  );
};
