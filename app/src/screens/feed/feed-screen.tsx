import { type FC, useEffect, useRef } from "react";

import { type LegendListRef } from "@legendapp/list/react-native";

import { Screen } from "@/components/ui/screen";
import { useFeedItems } from "@/feed/use-feed-items";
import { FeedHeader } from "@/screens/feed/components/feed-header";
import { FeedList } from "@/screens/feed/components/feed-list";

export const FeedScreen: FC = () => {
  const { items, loading, synced } = useFeedItems();
  const list = useRef<LegendListRef>(null);
  const preservePosition = useRef(false);

  useEffect(() => {
    // Stay at the top through the initial sync, then preserve the reading position.
    if (!preservePosition.current)
      void list.current?.scrollToOffset({ offset: 0, animated: false });
    if (synced) preservePosition.current = true;
  }, [synced]);

  return (
    <Screen style={{ paddingHorizontal: 0, paddingTop: 0, gap: 0 }}>
      <FeedHeader />
      <FeedList
        items={items}
        loading={loading}
        listRef={list}
        onScrollBeginDrag={() => {
          preservePosition.current = true;
        }}
      />
    </Screen>
  );
};
