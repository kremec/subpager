import { type FC } from "react";
import { Pressable, Share, View } from "react-native";

import { showErrorToast } from "@/components/ui/toast";
import { Typography } from "@/components/ui/typography";
import {
  formatPagerText,
  formatReceivedAt,
  formatRicUnit,
  formatSpinReport,
  spinEventUrl,
  spinMapUrl,
} from "@/pager/format-message";
import { messageLocation } from "@/pager/message-location";
import type { PagerMessage, SpinEvent } from "@/pager/types";
import { MessageContent } from "@/screens/history/components/message-content";
import { SpinReport } from "@/screens/history/components/spin-report";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import { withoutEchoes } from "@shared/pager-receptions";

interface MessageRowProps {
  message: PagerMessage;
  spinEvent?: SpinEvent;
}

export const MessageRow: FC<MessageRowProps> = (props) => {
  const { message, spinEvent } = props;
  const theme = useTheme();
  const receptions = withoutEchoes(message.receptions);
  const share = () => {
    const sections = [formatPagerText(message.content)];
    if (receptions.length > 0) {
      sections.push(
        [
          t("shareReceivedBy"),
          ...receptions.map(
            ({ ric, time, unitName }) =>
              `• ${formatRicUnit(ric, unitName)} — ${formatReceivedAt(time)}`,
          ),
        ].join("\n"),
      );
    }
    const location = messageLocation(message);
    if (location) sections.push(t("shareMap", { url: location.url }));
    if (spinEvent) {
      const { location, description } = formatSpinReport(spinEvent);
      const report = [
        t("shareSpin", { location, time: formatReceivedAt(spinEvent.eventAt) }),
      ];
      if (description) report.push(description);
      report.push(spinEventUrl(spinEvent.id));
      const map = spinMapUrl(spinEvent);
      if (map) report.push(t("shareApproximateLocation", { url: map }));
      sections.push(report.join("\n"));
    }
    void Share.share({ message: sections.join("\n\n") }).catch(() =>
      showErrorToast(t("shareFailed")),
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
        accessible={receptions.length > 0}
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
              {formatRicUnit(reception.ric, reception.unitName)}
            </Typography>
            <Typography variant="caption" color={theme.colors.textSecondary}>
              {formatReceivedAt(reception.time)}
            </Typography>
          </View>
        ))}
      </View>
      <MessageContent message={message} onShare={share} />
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
