import {
  createContext,
  type FC,
  type PropsWithChildren,
  use,
  useEffect,
  useMemo,
  useState,
} from "react";

import { addDatabaseChangeListener } from "expo-sqlite";

import { showErrorToast } from "@/components/ui/toast";
import { readFeed, visibleFeedItems } from "@/feed/feed-rows";
import { useConnectionStore } from "@/stores/connection-store";

const FeedContext = createContext<ReturnType<typeof useFeed> | null>(null);

export const FeedProvider: FC<PropsWithChildren> = (props) => {
  const feed = useFeed();
  return <FeedContext value={feed}>{props.children}</FeedContext>;
};

export function useFeedItems() {
  const feed = use(FeedContext);
  if (!feed) throw new Error("useFeedItems requires a FeedProvider");
  return feed;
}

function readSnapshot(uid: string | null, synced = false) {
  return { uid, feed: uid ? readFeed() : undefined, synced };
}

function useFeed() {
  const uid = useConnectionStore((state) =>
    state.approved ? state.uid : null,
  );
  const preferences = useConnectionStore((state) => state.preferences);
  const failed = useConnectionStore((state) => state.failed);
  const [snapshot, setSnapshot] = useState(() => readSnapshot(uid));
  const { feed, synced } = snapshot;

  // Reset the snapshot before rendering children without remounting navigation.
  if (snapshot.uid !== uid) setSnapshot(readSnapshot(uid));

  useEffect(() => {
    if (feed?.error) showErrorToast(feed.error);
  }, [feed?.error]);

  useEffect(() => {
    if (!uid) return;
    let frame: number | undefined;
    let receivedBatch = false;
    const refresh = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        setSnapshot(readSnapshot(uid, receivedBatch));
      });
    };
    const listener = addDatabaseChangeListener(({ tableName }) => {
      // The cursor is written once per batch, even for an empty initial sync.
      if (tableName !== "sync_state") return;
      receivedBatch = true;
      refresh();
    });
    refresh();
    return () => {
      listener.remove();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [uid]);

  const items = useMemo(() => {
    if (!feed || feed.uid !== uid) return [];
    return visibleFeedItems(feed.events, preferences);
  }, [feed, uid, preferences]);
  return { items: feed?.loading && !failed ? undefined : items, synced };
}
