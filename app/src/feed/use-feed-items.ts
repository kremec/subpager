import { useEffect, useMemo, useRef, useState } from "react";

import { addDatabaseChangeListener } from "expo-sqlite";

import { showErrorToast } from "@/components/ui/toast";
import { getHistoryVersion } from "@/db/repositories/pager-repository";
import { readFeed, visibleFeedItems } from "@/feed/feed-rows";
import { useConnectionStore } from "@/stores/connection-store";

export function useFeedItems() {
  const uid = useConnectionStore((state) =>
    state.approved ? state.uid : null,
  );
  const preferences = useConnectionStore((state) => state.preferences);
  const failed = useConnectionStore((state) => state.failed);
  const [feed, setFeed] = useState(readFeed);
  const initialRead = useRef(
    feed && feed.error === undefined
      ? { uid: feed.uid, version: getHistoryVersion() }
      : undefined,
  );
  const [synced, setSynced] = useState(false);

  useEffect(() => {
    if (feed?.error) showErrorToast(feed.error);
  }, [feed?.error]);

  useEffect(() => {
    // Only the first subscription can reuse the synchronous mount read.
    const initial = initialRead.current;
    initialRead.current = undefined;
    let frame: number | undefined;
    let receivedBatch = false;
    const refresh = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (
          !receivedBatch &&
          initial?.uid === uid &&
          initial.version === getHistoryVersion() &&
          useConnectionStore.getState().hasAccess(uid)
        )
          return;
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
    return visibleFeedItems(feed.events, preferences);
  }, [feed, uid, preferences]);
  return { items: feed?.loading && !failed ? undefined : items, synced };
}
