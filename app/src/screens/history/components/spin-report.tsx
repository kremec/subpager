import { type FC, useState } from "react";
import { Pressable, View } from "react-native";

import { openURL } from "expo-linking";

import {
  IconChevronDown,
  IconChevronUp,
  IconMapPin,
} from "@tabler/icons-react-native";

import { showErrorToast } from "@/components/ui/toast";
import { Typography } from "@/components/ui/typography";
import {
  formatReceivedAt,
  formatSpinReport,
  spinEventUrl,
  spinMapUrl,
} from "@/pager/format-message";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import type { SpinEvent } from "@shared/pager-event";

interface SpinReportProps {
  event: SpinEvent;
  onShare: () => void;
}

export const SpinReport: FC<SpinReportProps> = (props) => {
  const { event, onShare } = props;
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const { location, description } = formatSpinReport(event);
  const hasDescription = !!description;
  const mapUrl = spinMapUrl(event);
  const Header = hasDescription ? Pressable : View;
  const Chevron = expanded ? IconChevronUp : IconChevronDown;
  const open = (url: string) => {
    void openURL(url).catch(() => showErrorToast(t("openLinkFailed")));
  };
  return (
    <View
      style={{
        borderRadius: theme.radius.sm,
        backgroundColor: theme.colors.backgroundElement,
      }}
    >
      <Header
        accessibilityRole={hasDescription ? "button" : undefined}
        accessibilityLabel={
          hasDescription
            ? t(expanded ? "spinHide" : "spinShow", { location })
            : undefined
        }
        accessibilityState={hasDescription ? { expanded } : undefined}
        onPress={
          hasDescription ? () => setExpanded((value) => !value) : undefined
        }
        onLongPress={hasDescription ? onShare : undefined}
        style={{
          padding: theme.spacing.md,
          paddingBottom: hasDescription ? theme.spacing.md : 0,
          flexDirection: "row",
          alignItems: "center",
          gap: theme.spacing.md,
        }}
      >
        {hasDescription && (
          <Chevron
            size={14}
            color={theme.colors.textSecondary}
            strokeWidth={2}
          />
        )}
        <Typography variant="bodySmall" numberOfLines={2} style={{ flex: 1 }}>
          {location}
        </Typography>
        <Typography variant="caption" color={theme.colors.textSecondary}>
          {formatReceivedAt(event.eventAt)}
        </Typography>
      </Header>
      {hasDescription && expanded && (
        <View
          style={{
            paddingHorizontal: theme.spacing.md,
          }}
        >
          <Typography>{description}</Typography>
        </View>
      )}
      {(!hasDescription || expanded) && (
        <View
          style={{
            paddingHorizontal: theme.spacing.md,
            paddingBottom: theme.spacing.sm,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Pressable
            accessibilityRole="link"
            accessibilityLabel={t("spinOpen", { location })}
            onPress={() => open(spinEventUrl(event.id))}
            onLongPress={onShare}
            hitSlop={{ top: 6, bottom: 6 }}
            style={({ pressed }) => ({
              minWidth: 44,
              minHeight: 32,
              justifyContent: "center",
              opacity: pressed ? 0.55 : 1,
            })}
          >
            <Typography
              variant="bodySmall"
              style={{ textDecorationLine: "underline" }}
            >
              SPIN
            </Typography>
          </Pressable>
          {mapUrl && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("spinOpenMap", { location })}
              onPress={() => open(mapUrl)}
              onLongPress={onShare}
              hitSlop={{ top: 6, bottom: 6 }}
              style={({ pressed }) => ({
                minWidth: 44,
                minHeight: 32,
                alignItems: "flex-end",
                justifyContent: "center",
                opacity: pressed ? 0.55 : 1,
              })}
            >
              <IconMapPin
                strokeWidth={1.8}
                size={18}
                color={theme.colors.text}
              />
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
};
