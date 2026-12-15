import { type FC } from "react";
import { View } from "react-native";

import { ListRow } from "@/components/list-row";
import { IconName } from "@/components/ui/icon";
import { Switch } from "@/components/ui/switch";
import { SettingsSectionCard } from "@/screens/settings/components/settings-section-card";
import { useMessagePreferences } from "@/screens/settings/use-message-preferences";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";

export const MessageSettingsSection: FC = () => {
  const theme = useTheme();
  const { preferences, disabled, savePreference } = useMessagePreferences();

  return (
    <SettingsSectionCard
      icon={IconName.ALARM}
      title={t("messageTypes")}
      description={t("selectedRegionsHint")}
    >
      <View style={{ gap: theme.spacing.sm }}>
        {(["showTestMessages", "showVajaMessages"] as const).map(
          (preference) => (
            <ListRow
              key={preference}
              title={t(preference)}
              right={
                <Switch
                  accessibilityLabel={t(preference)}
                  value={preferences[preference]}
                  disabled={disabled}
                  onValueChange={(value) =>
                    void savePreference(preference, value)
                  }
                />
              }
            />
          ),
        )}
      </View>
    </SettingsSectionCard>
  );
};
