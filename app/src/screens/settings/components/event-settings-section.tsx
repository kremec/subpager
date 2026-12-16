import { type FC } from "react";
import { View } from "react-native";

import { IconCategory } from "@tabler/icons-react-native";

import { ListRow } from "@/components/list-row";
import { Switch } from "@/components/ui/switch";
import { SettingsSectionCard } from "@/screens/settings/components/settings-section-card";
import { useConnectionStore } from "@/stores/connection-store";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";

export const EventSettingsSection: FC = () => {
  const theme = useTheme();
  const preferences = useConnectionStore((state) => state.preferences);
  const disabled = useConnectionStore((state) => !state.registration);
  const savePreference = useConnectionStore((state) => state.savePreference);

  return (
    <SettingsSectionCard
      icon={IconCategory}
      title={t("eventTypes")}
      description={t("eventTypesHint")}
    >
      <View style={{ gap: theme.spacing.sm }}>
        {(["showTestEvents", "showVajaEvents"] as const).map((preference) => (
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
        ))}
      </View>
    </SettingsSectionCard>
  );
};
