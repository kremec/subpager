import { type FC } from "react";
import { Pressable, Share, View } from "react-native";

import IconShare2 from "@tabler/icons-react-native/IconShare2";

import { showErrorToast } from "@/components/ui/toast";
import { Typography } from "@/components/ui/typography";
import { useConnectionStore } from "@/stores/connection-store";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";

export const DeviceIdentity: FC = () => {
  const uid = useConnectionStore((state) => state.uid);
  const theme = useTheme();

  function share() {
    if (!uid) return;
    void Share.share({ message: uid }).catch(() =>
      showErrorToast(t("deviceIdShareFailed")),
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={uid ? t("deviceIdShare", { uid }) : undefined}
      disabled={!uid}
      onPress={share}
      style={({ pressed }) => ({
        minHeight: 64,
        padding: theme.spacing.md,
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.sm,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: theme.radius.lg,
        backgroundColor: pressed
          ? theme.colors.backgroundElement
          : theme.colors.surface,
      })}
    >
      <View
        style={{
          flex: 1,
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          columnGap: theme.spacing.sm,
          rowGap: theme.spacing.xs,
        }}
      >
        <Typography variant="bodySmallSemibold">{t("deviceId")}</Typography>
        <Typography
          variant="bodySmall"
          color={theme.colors.textSecondary}
          style={{ fontSize: 13 }}
        >
          {uid ?? t("deviceIdCreating")}
        </Typography>
      </View>
      <IconShare2
        strokeWidth={1.8}
        color={theme.colors.textSecondary}
        size={22}
      />
    </Pressable>
  );
};
