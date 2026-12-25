import { type FC, type ReactNode } from "react";
import { View } from "react-native";

import { Typography } from "@/components/ui/typography";
import { useTheme } from "@/theme/use-theme";

interface ListRowProps {
  title: string;
  right: ReactNode;
}

export const ListRow: FC<ListRowProps> = (props) => {
  const { title, right } = props;
  const theme = useTheme();

  return (
    <View
      style={{
        flexDirection: "row",
        gap: theme.spacing.md,
        alignItems: "center",
      }}
    >
      <Typography variant="bodyStrong" style={{ flex: 1 }}>
        {title}
      </Typography>
      {right}
    </View>
  );
};
