import { type FC } from "react";
import { View } from "react-native";

import { AppUpdates } from "@/components/app-updates";
import { DeviceIdentity } from "@/components/device-identity";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { Typography } from "@/components/ui/typography";
import { EventSettingsSection } from "@/screens/settings/components/event-settings-section";
import { RegionSettingsSection } from "@/screens/settings/components/region-settings-section";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";

interface SettingsSheetProps {
  visible: boolean;
  onClose: () => void;
}

export const SettingsSheet: FC<SettingsSheetProps> = (props) => {
  const { visible, onClose } = props;
  const theme = useTheme();

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <View
        style={{
          width: "100%",
          maxWidth: 820,
          alignSelf: "center",
          padding: theme.spacing.lg,
          paddingBottom: theme.spacing.xl,
          gap: theme.spacing.lg,
        }}
      >
        <Typography variant="title">{t("settings")}</Typography>
        <EventSettingsSection />
        <RegionSettingsSection />
        <DeviceIdentity />
        <AppUpdates />
      </View>
    </BottomSheet>
  );
};
