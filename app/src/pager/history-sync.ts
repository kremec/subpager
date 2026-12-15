import { AppState } from "react-native";

import {
  collection,
  onSnapshot,
  query,
  Timestamp,
  where,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from "firebase/firestore";

import { cacheMessages, syncCursor } from "@/db/repositories/pager-repository";
import { getFirebase } from "@/pager/firebase";
import type { PagerMessage } from "@/pager/types";
import { useConnectionStore } from "@/stores/connection-store";
import { t } from "@/translation/use-translation";

function readBatch(
  documents: readonly QueryDocumentSnapshot[],
  cursor: Timestamp,
) {
  const messages: PagerMessage[] = [];
  const removedIds: string[] = [];
  for (const item of documents) {
    const data = item.data() as Omit<PagerMessage, "id"> & {
      updatedAt: Timestamp;
      deleted?: boolean;
    };
    if (data.updatedAt > cursor) cursor = data.updatedAt;
    // The server retains deletion markers so offline devices can catch up.
    if (data.deleted) {
      removedIds.push(item.id);
      continue;
    }
    messages.push({
      id: item.id,
      receptions: data.receptions,
      content: data.content,
      location: data.location ?? null,
      spinEvent: data.spinEvent ?? null,
    });
  }
  return { messages, removedIds, cursor };
}

function watchHistory(uid: string) {
  const { hasAccess, fail } = useConnectionStore.getState();
  const events = collection(getFirebase().database, "pagerEvents");
  const since = syncCursor();
  let cursor = since
    ? new Timestamp(since.seconds, since.nanoseconds)
    : new Timestamp(0, 0);
  const feed = since ? query(events, where("updatedAt", ">=", cursor)) : events;
  let first = true;

  function receive(snapshot: QuerySnapshot) {
    if (!hasAccess(uid)) return;
    if (snapshot.metadata.fromCache) {
      // Replay the full query when the server confirms the cached snapshot.
      first = true;
      return;
    }
    const documents = first
      ? snapshot.docs
      : snapshot
          .docChanges()
          .filter((change) => change.type !== "removed")
          .map((change) => change.doc);
    if (!documents.length && !first) return;
    const batch = readBatch(documents, cursor);
    const { seconds, nanoseconds } = batch.cursor;
    try {
      cacheMessages({
        ...batch,
        cursor: { seconds, nanoseconds },
        reset: first && !since,
      });
      cursor = batch.cursor;
      first = false;
    } catch {
      first = true;
      fail(t("historySaveFailed"));
    }
  }

  return onSnapshot(feed, { includeMetadataChanges: true }, receive, (error) =>
    fail(error.message),
  );
}

export function startHistory(uid: string) {
  let unsubscribe: (() => void) | undefined;
  const { hasAccess, fail } = useConnectionStore.getState();

  function update(active: boolean) {
    if (!active) {
      unsubscribe?.();
      unsubscribe = undefined;
      return;
    }
    if (!hasAccess(uid)) return;
    try {
      unsubscribe ??= watchHistory(uid);
    } catch {
      fail(t("historyReadFailed"));
    }
  }

  update(AppState.currentState === "active");
  const listener = AppState.addEventListener("change", (state) =>
    update(state === "active"),
  );
  return () => {
    listener.remove();
    unsubscribe?.();
  };
}
