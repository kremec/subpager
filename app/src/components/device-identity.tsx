import { type FC, useState } from "react";
import { Pressable } from "react-native";

import { setStringAsync } from "expo-clipboard";

import IconCheck from "@tabler/icons-react-native/IconCheck";
import IconCopy from "@tabler/icons-react-native/IconCopy";

import { showErrorToast } from "@/components/ui/toast";
import { Typography } from "@/components/ui/typography";
import { useConnectionStore } from "@/stores/connection-store";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";

export const DeviceIdentity: FC = () => {
  const uid = useConnectionStore((state) => state.uid);
  const theme = useTheme();
  const [copied, setCopied] = useState(false);

  async function copy() {
    if (!uid) return;
    try {
      await setStringAsync(uid);
      setCopied(true);
    } catch {
      showErrorToast(t("deviceIdCopyFailed"));
    }
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        copied ? t("deviceIdCopied") : t("deviceIdCopy", { uid: uid ?? "" })
      }
      accessibilityState={{ disabled: !uid }}
      disabled={!uid}
      onPress={() => void copy()}
      style={({ pressed }) => ({
        minHeight: 70,
        paddingHorizontal: theme.spacing.lg,
        paddingVertical: theme.spacing.md,
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.md,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: theme.radius.lg,
        backgroundColor: pressed
          ? theme.colors.backgroundElement
          : theme.colors.surface,
      })}
    >
      <Typography style={{ includeFontPadding: false }}>
        {t("deviceId")}
      </Typography>
      <Typography
        variant="bodySmall"
        color={theme.colors.textSecondary}
        numberOfLines={1}
        ellipsizeMode="middle"
        style={{
          flex: 1,
          minWidth: 0,
          textAlign: "right",
          includeFontPadding: false,
        }}
      >
        {uid ?? t("deviceIdCreating")}
      </Typography>
      {copied && (
        <IconCheck strokeWidth={1.8} color={theme.colors.success} size={20} />
      )}
      {!copied && (
        <IconCopy
          strokeWidth={1.8}
          color={theme.colors.textSecondary}
          size={20}
        />
      )}
    </Pressable>
  );
};
