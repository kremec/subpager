import { AppState } from "react-native";

import { showErrorToast } from "@/components/ui/toast";
import {
  cachedHistory,
  cacheMessages,
} from "@/db/repositories/pager-repository";
import { watchMessages } from "@/pager/firebase";
import type { PagerMessage, SyncTimestamp } from "@/pager/types";
import { useConnectionStore } from "@/stores/connection-store";
import { useHistoryStore } from "@/stores/history-store";
import { useSettingsStore } from "@/stores/settings-store";
import { t } from "@/translation/use-translation";

export function startHistory(uid: string | null) {
  const { hasAccess } = useConnectionStore.getState();
  const set = useHistoryStore.setState;
  const ownsCache = () => useSettingsStore.getState().approval?.uid === uid;
  let saved;
  if (uid && hasAccess(uid) && ownsCache()) {
    try {
      saved = cachedHistory();
    } catch {
      showErrorToast(t("historyReadFailed"));
    }
  }
  const messages = saved?.messages ?? [];
  let cursor: SyncTimestamp | undefined = saved?.cursor;
  set({
    uid,
    messages,
    loading: !!uid && !cursor,
    syncVersion: 0,
  });
  if (!uid) return;

  let unsubscribeMessages: (() => void) | undefined;
  let messageGeneration = 0;
  const currentMessages = new Map<string, PagerMessage>(
    messages.map((message) => [message.id, message]),
  );
  const attachMessages = () => {
    const generation = ++messageGeneration;
    let first = true;
    unsubscribeMessages = watchMessages(
      cursor,
      (next) => {
        if (!hasAccess(uid) || generation !== messageGeneration) return false;
        if (next.reset) currentMessages.clear();
        for (const id of next.removedIds) currentMessages.delete(id);
        for (const message of next.messages)
          currentMessages.set(message.id, message);
        set((state) => ({
          messages: [...currentMessages.values()],
          loading: false,
          syncVersion: state.syncVersion + (first ? 1 : 0),
        }));
        first = false;
        try {
          if (!ownsCache()) return false;
          cacheMessages(next);
          cursor = next.cursor;
          return true;
        } catch {
          showErrorToast(t("historySaveFailed"));
          return false;
        }
      },
      (error) => {
        if (generation !== messageGeneration || !hasAccess(uid)) return;
        unsubscribeMessages = undefined;
        showErrorToast(error.message);
        set({ loading: false });
      },
    );
  };
  const detachMessages = () => {
    ++messageGeneration;
    unsubscribeMessages?.();
    unsubscribeMessages = undefined;
  };
  if (AppState.currentState === "active") attachMessages();
  const appState = AppState.addEventListener("change", (state) => {
    if (state !== "active") detachMessages();
    else if (!unsubscribeMessages && hasAccess(uid)) attachMessages();
  });
  return () => {
    detachMessages();
    appState.remove();
  };
}
