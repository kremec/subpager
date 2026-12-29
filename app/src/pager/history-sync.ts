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

import { cacheEvents, syncCursor } from "@/db/repositories/pager-repository";
import { getFirebase } from "@/pager/firebase";
import { useConnectionStore } from "@/stores/connection-store";
import { t } from "@/translation/use-translation";
import type { StoredEvent } from "@/types/events";

function readBatch(
  documents: readonly QueryDocumentSnapshot[],
  cursor: Timestamp,
) {
  const events: StoredEvent[] = [];
  const removedIds: string[] = [];
  for (const item of documents) {
    const data = item.data();
    if (data.updatedAt > cursor) cursor = data.updatedAt;
    // The server retains deletion markers so offline devices can catch up.
    if (data.deleted) {
      removedIds.push(item.id);
      continue;
    }
    events.push({
      id: item.id,
      receptions: data.receptions,
      content: data.content,
      location: data.location ?? null,
      spinEvent: data.spinEvent ?? null,
    });
  }
  return { events, removedIds, cursor };
}

function watchHistory(uid: string) {
  const { hasAccess, fail } = useConnectionStore.getState();
  const events = collection(getFirebase().database, "pagerEvents");
  const saved = syncCursor();
  let cursor = new Timestamp(saved?.seconds ?? 0, saved?.nanoseconds ?? 0);
  const feed = query(events, where("updatedAt", ">=", cursor));

  // Use changes only after the full query result is safely in SQLite.
  let synced = false;

  function receive(snapshot: QuerySnapshot) {
    if (!hasAccess(uid)) {
      synced = false;
      return;
    }
    if (snapshot.metadata.fromCache) {
      // A metadata-only disconnect leaves SQLite current. Replay any skipped data changes.
      if (synced && snapshot.docChanges().length) synced = false;
      return;
    }
    const documents = synced
      ? snapshot
          .docChanges()
          .filter((change) => change.type !== "removed")
          .map((change) => change.doc)
      : snapshot.docs;
    if (synced && !documents.length) return;

    try {
      const batch = readBatch(documents, cursor);
      cacheEvents(batch);
      cursor = batch.cursor;
      synced = true;
    } catch {
      synced = false;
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

  function update(state: typeof AppState.currentState) {
    if (state !== "active" || !hasAccess(uid)) {
      unsubscribe?.();
      unsubscribe = undefined;
      return;
    }
    try {
      unsubscribe ??= watchHistory(uid);
    } catch {
      fail(t("historyReadFailed"));
    }
  }

  update(AppState.currentState);
  const listener = AppState.addEventListener("change", update);
  return () => {
    listener.remove();
    unsubscribe?.();
  };
}
