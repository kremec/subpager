import { type FC } from "react";
import { View } from "react-native";

import { DeviceIdentity } from "@/components/device-identity";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { Button } from "@/components/ui/button";
import { showErrorToast } from "@/components/ui/toast";
import { Typography } from "@/components/ui/typography";
import {
  type MessagePreference,
  saveMessagePreference,
} from "@/pager/firebase";
import { SettingsSwitch } from "@/screens/settings/settings-switch";
import { useConnectionStore } from "@/stores/connection-store";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import { regions } from "@shared/message-filters";

interface SettingsSheetProps {
  visible: boolean;
  onClose: () => void;
}

export const SettingsSheet: FC<SettingsSheetProps> = (props) => {
  const { visible, onClose } = props;
  const theme = useTheme();
  const uid = useConnectionStore((state) => state.uid);
  const preferences = useConnectionStore((state) => state.preferences);
  const disabled = useConnectionStore(
    (state) => !state.approved || !state.registration,
  );
  const { disabledRegions } = preferences;
  const allEnabled = disabledRegions.length === 0;
  const savePreference = async (
    preference: MessagePreference,
    enabled: boolean,
  ) => {
    if (!uid || disabled) return;
    try {
      await saveMessagePreference(uid, preference, enabled);
    } catch (error) {
      showErrorToast(
        error instanceof Error
          ? t("messageSettingsSaveError", { error: error.message })
          : t("messageSettingsSaveFailed"),
      );
    }
  };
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
        <Typography variant="titleSmall">
          {t("feedAndNotifications")}
        </Typography>
        <View>
          {(["showTestMessages", "showVajaMessages"] as const).map(
            (preference) => (
              <SettingsSwitch
                key={preference}
                label={t(preference)}
                value={preferences[preference]}
                disabled={disabled}
                onValueChange={(value) =>
                  void savePreference(preference, value)
                }
              />
            ),
          )}
          <Typography variant="bodySmall" color={theme.colors.textSecondary}>
            {t("selectedRegionsHint")}
          </Typography>
        </View>
        <View>
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Typography variant="bodyStrong" style={{ flex: 1 }}>
              {t("dispatchRegions")}
            </Typography>
            <Button
              variant="ghost"
              disabled={disabled}
              onPress={() => void savePreference("allRegions", !allEnabled)}
            >
              {allEnabled ? t("disableAll") : t("enableAll")}
            </Button>
          </View>
          {regions.map((region) => (
            <SettingsSwitch
              key={region}
              label={region === "unknown" ? t("regionUnknown") : region}
              value={!disabledRegions.includes(region)}
              disabled={disabled}
              onValueChange={(value) => void savePreference(region, value)}
            />
          ))}
        </View>
        <DeviceIdentity />
      </View>
    </BottomSheet>
  );
};
