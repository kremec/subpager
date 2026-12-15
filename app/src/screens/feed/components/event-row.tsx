import { type FC } from "react";
import { Pressable, View } from "react-native";

import { Typography } from "@/components/ui/typography";
import { shareEvent } from "@/feed/event-actions";
import { PagerEventContent } from "@/screens/feed/components/pager-event-content";
import { SpinEventContent } from "@/screens/feed/components/spin-event-content";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import type { Event } from "@/types/events";

interface EventRowProps {
  event: Event;
}

export const EventRow: FC<EventRowProps> = (props) => {
  const { event } = props;
  const theme = useTheme();
  const { id, spinEvent, ...pagerEvent } = event;
  const share = () => shareEvent(event);

  return (
    <Pressable
      accessible={false}
      focusable={false}
      onLongPress={share}
      style={{
        padding: theme.spacing.lg,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        gap: theme.spacing.sm,
      }}
    >
      <View
        accessible
        accessibilityActions={[{ name: "share", label: t("shareEvent") }]}
        onAccessibilityAction={(action) => {
          if (action.nativeEvent.actionName === "share") share();
        }}
        style={{ gap: theme.spacing.xs }}
      >
        {pagerEvent.receptions.map((reception, index) => (
          <View
            key={`${reception.ric}:${reception.time}:${index}`}
            style={{
              flexDirection: "row",
              alignItems: "baseline",
              gap: theme.spacing.sm,
            }}
          >
            <Typography
              variant="bodySmallSemibold"
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{ flex: 1, minWidth: 0 }}
            >
              {reception.unitName}
            </Typography>
            <Typography variant="caption" color={theme.colors.textSecondary}>
              {reception.timeLabel}
            </Typography>
          </View>
        ))}
      </View>
      {!!pagerEvent.content && (
        <PagerEventContent pagerEvent={pagerEvent} onShare={share} />
      )}
      {spinEvent && (
        <SpinEventContent
          key={`${id}:${spinEvent.id}`}
          spinEvent={spinEvent}
          onShare={share}
        />
      )}
    </Pressable>
  );
};
