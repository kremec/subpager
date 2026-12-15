import { useEffect, useMemo, useState } from "react";

import { addDatabaseChangeListener } from "expo-sqlite";

import { showErrorToast } from "@/components/ui/toast";
import { readFeed, visibleFeedItems } from "@/feed/feed-rows";
import { useConnectionStore } from "@/stores/connection-store";

export function useFeedItems() {
  const uid = useConnectionStore((state) =>
    state.approved ? state.uid : null,
  );
  const preferences = useConnectionStore((state) => state.preferences);
  const error = useConnectionStore((state) => state.error);
  const [feed, setFeed] = useState(readFeed);
  const [synced, setSynced] = useState(false);

  useEffect(() => {
    if (feed?.error) showErrorToast(feed.error);
  }, [feed?.error]);

  useEffect(() => {
    let frame: number | undefined;
    let receivedBatch = false;
    const refresh = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        setFeed(readFeed());
        setSynced(receivedBatch);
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
    return visibleFeedItems(feed.messages, preferences);
  }, [feed, uid, preferences]);
  return { items, loading: !error && !!feed?.loading, synced };
}
