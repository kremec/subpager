import { type FC } from "react";

import { Screen } from "@/components/ui/screen";
import { useFeedItems } from "@/feed/use-feed-items";
import { FeedHeader } from "@/screens/feed/components/feed-header";
import { FeedList } from "@/screens/feed/components/feed-list";

export const FeedScreen: FC = () => {
  const feed = useFeedItems();

  return (
    <Screen style={{ paddingHorizontal: 0, paddingTop: 0, gap: 0 }}>
      <FeedHeader />
      <FeedList items={feed.items} synced={feed.synced} />
    </Screen>
  );
};
