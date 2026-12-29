import { type FC } from "react";
import { Text } from "react-native";

import { Typography } from "@/components/ui/typography";
import { openEventLink } from "@/feed/event-actions";
import { t } from "@/translation/use-translation";
import type { Event } from "@/types/events";

interface PagerEventContentProps {
  event: Pick<Event, "content" | "location">;
  onShare: () => void;
}

export const PagerEventContent: FC<PagerEventContentProps> = (props) => {
  const { event, onShare } = props;
  const { content, location } = event;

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
