import { type FC } from "react";
import { Text } from "react-native";

import { openURL } from "expo-linking";

import { showErrorToast } from "@/components/ui/toast";
import { Typography } from "@/components/ui/typography";
import { formatMessageContent, formatPagerText } from "@/pager/format-message";
import { messageLocation } from "@/pager/message-location";
import type { PagerMessage } from "@/pager/types";
import { t } from "@/translation/use-translation";

interface MessageContentProps {
  message: PagerMessage;
  onShare: () => void;
}

export const MessageContent: FC<MessageContentProps> = (props) => {
  const { message, onShare } = props;
  const span = messageLocation(message);
  return (
    <Typography>
      {!span && formatPagerText(message.content)}
      {span && formatMessageContent(span.before)}
      {span && (
        <Text
          accessibilityRole="link"
          accessibilityLabel={t("openMap", { location: span.location })}
          style={{ textDecorationLine: "underline" }}
          onPress={(event) => {
            event.stopPropagation();
            void openURL(span.url).catch(() =>
              showErrorToast(t("openMapFailed")),
            );
          }}
          onLongPress={(event) => {
            event.stopPropagation();
            onShare();
          }}
        >
          {formatMessageContent(span.location)}
        </Text>
      )}
      {span && formatMessageContent(span.after)}
    </Typography>
  );
};
