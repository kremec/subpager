import { type FC } from "react";
import { Pressable, Share, View } from "react-native";

import { showErrorToast } from "@/components/ui/toast";
import { Typography } from "@/components/ui/typography";
import { MessageContent } from "@/screens/feed/components/message-content";
import { SpinReport } from "@/screens/feed/components/spin-report";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import type { PagerMessage } from "@/types/pager-message";

interface MessageRowProps {
  message: PagerMessage;
}

export const MessageRow: FC<MessageRowProps> = (props) => {
  const { message } = props;
  const theme = useTheme();
  const { content, receptions, location, spinEvent } = message;
  const share = () => {
    const units = receptions.map(
      ({ unitName, timeLabel }) => `• ${unitName} — ${timeLabel}`,
    );
    const sections = [content, [t("shareReceivedBy"), ...units].join("\n")];
    if (location) sections.push(t("shareMap", { url: location.url }));
    if (spinEvent) {
      const { label, timeLabel, description, url, mapUrl } = spinEvent;
      sections.push(
        [
          t("shareSpin", { location: label, time: timeLabel }),
          description,
          url,
          mapUrl && t("shareApproximateLocation", { url: mapUrl }),
        ]
          .filter(Boolean)
          .join("\n"),
      );
    }
    void Share.share({ message: sections.filter(Boolean).join("\n\n") }).catch(
      () => showErrorToast(t("shareFailed")),
    );
  };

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
        accessibilityActions={[{ name: "share", label: t("shareMessage") }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "share") share();
        }}
        style={{ gap: theme.spacing.xs }}
      >
        {receptions.map((reception, index) => (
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
      {!!content && <MessageContent message={message} onShare={share} />}
      {spinEvent && (
        <SpinReport
          key={`${message.id}:${spinEvent.id}`}
          event={spinEvent}
          onShare={share}
        />
      )}
    </Pressable>
  );
};
