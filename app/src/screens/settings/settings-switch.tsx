import { type FC } from "react";
import { View } from "react-native";

import { Switch } from "@/components/ui/switch";
import { Typography } from "@/components/ui/typography";
import { useTheme } from "@/theme/use-theme";

interface SettingsSwitchProps {
  label: string;
  value: boolean;
  disabled: boolean;
  onValueChange: (enabled: boolean) => void;
}

export const SettingsSwitch: FC<SettingsSwitchProps> = (props) => {
  const { label, ...switchProps } = props;
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.md,
        minHeight: 44,
      }}
    >
      <Typography style={{ flex: 1 }}>{label}</Typography>
      <Switch accessibilityLabel={label} {...switchProps} />
    </View>
  );
};
