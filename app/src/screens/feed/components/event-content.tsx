import { type FC } from "react";
import { Text } from "react-native";

import { openURL } from "expo-linking";

import { showErrorToast } from "@/components/ui/toast";
import { Typography } from "@/components/ui/typography";
import { t } from "@/translation/use-translation";
import type { PagerEvent } from "@/types/events";

interface EventContentProps {
  pagerEvent: PagerEvent;
  onShare: () => void;
}

export const EventContent: FC<EventContentProps> = (props) => {
  const { pagerEvent, onShare } = props;
  const span = pagerEvent.location;
  return (
    <Typography>
      {span ? span.before : pagerEvent.content}
      {span && (
        <Text
          accessibilityRole="link"
          accessibilityLabel={t("openMap", { location: span.text })}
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
          {span.text}
        </Text>
      )}
      {span?.after}
    </Typography>
  );
};
