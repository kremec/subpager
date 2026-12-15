import { type FC } from "react";
import { Text } from "react-native";

import { Typography } from "@/components/ui/typography";
import { openEventLink } from "@/feed/event-actions";
import { t } from "@/translation/use-translation";
import type { PagerEvent } from "@/types/events";

interface PagerEventContentProps {
  pagerEvent: PagerEvent;
  onShare: () => void;
}

export const PagerEventContent: FC<PagerEventContentProps> = (props) => {
  const { pagerEvent, onShare } = props;
  const { content, location } = pagerEvent;

  return (
    <Typography>
      {location?.before ?? content}
      {location && (
        <Text
          accessibilityRole="link"
          accessibilityLabel={t("openMap", { location: location.text })}
          style={{ textDecorationLine: "underline" }}
          onPress={(event) => {
            event.stopPropagation();
            openEventLink(location.url);
          }}
          onLongPress={(event) => {
            event.stopPropagation();
            onShare();
          }}
        >
          {location.text}
        </Text>
      )}
      {location?.after}
    </Typography>
  );
};
