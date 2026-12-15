import { type FC } from "react";
import { View } from "react-native";

import { ListRow } from "@/components/list-row";
import { Button } from "@/components/ui/button";
import { IconName } from "@/components/ui/icon";
import { Switch } from "@/components/ui/switch";
import { SettingsSectionCard } from "@/screens/settings/components/settings-section-card";
import { useConnectionStore } from "@/stores/connection-store";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import { regions } from "@shared/event-filters";

export const RegionSettingsSection: FC = () => {
  const theme = useTheme();
  const disabledRegions = useConnectionStore(
    (state) => state.preferences.disabledRegions,
  );
  const disabled = useConnectionStore((state) => !state.registration);
  const savePreference = useConnectionStore((state) => state.savePreference);
  const allEnabled = disabledRegions.length === 0;

  return (
    <SettingsSectionCard
      icon={IconName.COMPASS}
      title={t("dispatchRegions")}
      description={t("dispatchRegionsHint")}
      right={
        <Button
          variant="ghost"
          disabled={disabled}
          onPress={() => void savePreference("allRegions", !allEnabled)}
        >
          {allEnabled ? t("disableAll") : t("enableAll")}
        </Button>
      }
    >
      <View style={{ gap: theme.spacing.sm }}>
        {regions.map((region) => {
          const label = region === "unknown" ? t("regionUnknown") : region;
          return (
            <ListRow
              key={region}
              title={label}
              right={
                <Switch
                  accessibilityLabel={label}
                  value={!disabledRegions.includes(region)}
                  disabled={disabled}
                  onValueChange={(value) => void savePreference(region, value)}
                />
              }
            />
          );
        })}
      </View>
    </SettingsSectionCard>
  );
};
