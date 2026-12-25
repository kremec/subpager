import { type FC, useState } from "react";
import { Pressable, View } from "react-native";

import IconChevronDown from "@tabler/icons-react-native/IconChevronDown";
import IconChevronUp from "@tabler/icons-react-native/IconChevronUp";
import IconMapPin from "@tabler/icons-react-native/IconMapPin";

import { IconButton } from "@/components/ui/icon-button";
import { Typography } from "@/components/ui/typography";
import { openEventLink } from "@/feed/event-actions";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import type { SpinEvent } from "@/types/events";

interface SpinEventContentProps {
  spinEvent: SpinEvent;
  onShare: () => void;
}

export const SpinEventContent: FC<SpinEventContentProps> = (props) => {
  const { spinEvent, onShare } = props;
  const { colors, radius, spacing } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const { label: location, description, timeLabel, url, mapUrl } = spinEvent;
  const heading = (
    <View
      style={{
        padding: spacing.md,
        paddingBottom: description ? spacing.md : 0,
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.md,
      }}
    >
      {!!description && expanded && (
        <IconChevronUp size={14} color={colors.textSecondary} />
      )}
      {!!description && !expanded && (
        <IconChevronDown size={14} color={colors.textSecondary} />
      )}
      <Typography variant="bodySmall" numberOfLines={2} style={{ flex: 1 }}>
        {location}
      </Typography>
      <Typography variant="caption" color={colors.textSecondary}>
        {timeLabel}
      </Typography>
    </View>
  );

  return (
    <View
      style={{
        borderRadius: radius.sm,
        backgroundColor: colors.backgroundElement,
      }}
    >
      {!description && heading}
      {!!description && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(expanded ? "spinHide" : "spinShow", {
            location,
          })}
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          onLongPress={onShare}
        >
          {heading}
        </Pressable>
      )}
      {(!description || expanded) && (
        <View
          style={{ paddingHorizontal: spacing.md, paddingBottom: spacing.sm }}
        >
          {!!description && <Typography>{description}</Typography>}
          <View
            style={{ flexDirection: "row", justifyContent: "space-between" }}
          >
            <IconButton
              plain
              size={32}
              style={{ width: "auto", minWidth: 44, alignItems: "flex-start" }}
              hitSlop={6}
              accessibilityRole="link"
              accessibilityLabel={t("spinOpen", { location })}
              onPress={() => openEventLink(url)}
              onLongPress={onShare}
            >
              <Typography
                variant="bodySmall"
                style={{ textDecorationLine: "underline" }}
              >
                SPIN
              </Typography>
            </IconButton>
            {mapUrl && (
              <IconButton
                plain
                size={32}
                style={{ width: 44, alignItems: "flex-end" }}
                hitSlop={6}
                accessibilityLabel={t("spinOpenMap", { location })}
                onPress={() => openEventLink(mapUrl)}
                onLongPress={onShare}
              >
                <IconMapPin strokeWidth={1.8} size={18} color={colors.text} />
              </IconButton>
            )}
          </View>
        </View>
      )}
    </View>
  );
};
