import { type FC, type PropsWithChildren } from "react";
import { View } from "react-native";

import type { Icon } from "@tabler/icons-react-native";

import { Card } from "@/components/ui/card";
import { Typography } from "@/components/ui/typography";
import { useTheme } from "@/theme/use-theme";

interface SettingsSectionCardProps {
  icon: Icon;
  title: string;
  description: string;
}

export const SettingsSectionCard: FC<
  PropsWithChildren<SettingsSectionCardProps>
> = (props) => {
  const { icon: SectionIcon, title, description, children } = props;
  const theme = useTheme();

  return (
    <Card>
      <View style={{ gap: theme.spacing.lg }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: theme.spacing.xs,
          }}
        >
          <View
            style={{
              width: 40,
              height: 40,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <SectionIcon
              strokeWidth={1.8}
              size={28}
              color={theme.colors.textSecondary}
            />
          </View>
          <View style={{ flex: 1, gap: theme.spacing.xxs }}>
            <Typography variant="titleSmall">{title}</Typography>
            <Typography variant="bodySmall" color={theme.colors.textSecondary}>
              {description}
            </Typography>
          </View>
        </View>
        {children && <View>{children}</View>}
      </View>
    </Card>
  );
};
