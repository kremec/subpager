import { type FC } from "react";
import { Text } from "react-native";

import { Typography } from "@/components/ui/typography";
import { openEventLink } from "@/feed/event-actions";
import { t } from "@/translation/use-translation";
import { type Event, mapUrl } from "@/types/events";
import { locationPattern } from "@shared/events";

interface PagerEventContentProps {
  event: Pick<Event, "content" | "location">;
  onShare: () => void;
}

export const PagerEventContent: FC<PagerEventContentProps> = (props) => {
  const { event, onShare } = props;
  const { content, location } = event;

  const start = location ? content.search(locationPattern(location)) : -1;
  if (!location || start < 0) return <Typography>{content}</Typography>;

  return (
    <Typography>
      {content.slice(0, start)}
      <Text
        accessibilityRole="link"
        accessibilityLabel={t("openMap", { location })}
        style={{ textDecorationLine: "underline" }}
        onPress={(event) => {
          event.stopPropagation();
          openEventLink(mapUrl(`${location}, Slovenija`));
        }}
        onLongPress={(event) => {
          event.stopPropagation();
          onShare();
        }}
      >
        {location}
      </Text>
      {content.slice(start + location.length)}
    </Typography>
  );
};
