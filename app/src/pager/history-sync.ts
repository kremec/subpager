import { AppState } from "react-native";

import { showErrorToast } from "@/components/ui/toast";
import {
  cachedMessages,
  cachedSpinEvents,
  cachedSync,
  cacheMessages,
  cacheSpinEvent,
} from "@/db/repositories/pager-repository";
import { watchMessages, watchSpinEvent } from "@/pager/firebase";
import type { CachedSync, PagerMessage, SpinEvent } from "@/pager/types";
import { useConnectionStore } from "@/stores/connection-store";
import { useHistoryStore } from "@/stores/history-store";
import { t } from "@/translation/use-translation";

export function startHistory(uid: string | null) {
  const { hasAccess } = useConnectionStore.getState();
  const set = useHistoryStore.setState;
  let cancelled = false;
  const allowed = () => !cancelled && !!uid && hasAccess(uid);
  let saved: PagerMessage[] | null = null;
  let savedSpinEvents: SpinEvent[] = [];
  let sync: CachedSync = {
    initialized: false,
    cursor: { seconds: 0, nanoseconds: 0 },
  };
  if (uid && hasAccess(uid)) {
    try {
      saved = cachedMessages(uid);
      savedSpinEvents = cachedSpinEvents(uid);
      sync = cachedSync(uid);
    } catch {
      showErrorToast(t("historyReadFailed"));
    }
  }
  set({
    uid,
    messages: saved ?? [],
    spinEvents: new Map(savedSpinEvents.map((event) => [event.id, event])),
    loading: !!uid && !saved?.length,
    syncVersion: 0,
  });
  if (!uid) return;

  let messagesFailed = false;
  let unsubscribeMessages = () => {};
  let messagesAttached = false;
  let messageGeneration = 0;
  let active = AppState.currentState === "active";
  const currentMessages = new Map(
    saved?.map((message) => [message.id, message]),
  );
  const spinSubscriptions = new Map<
    string,
    { unsubscribe: () => void; failed: boolean }
  >();
  const attachSpinEvents = () => {
    const ids = new Set(
      [...currentMessages.values()].flatMap((message) =>
        message.spinEventId ? [message.spinEventId] : [],
      ),
    );
    for (const [id, subscription] of spinSubscriptions) {
      if (!ids.has(id) || subscription.failed) {
        subscription.unsubscribe();
        spinSubscriptions.delete(id);
      }
    }
    if (!active || !allowed()) return;
    for (const id of ids) {
      if (spinSubscriptions.has(id)) continue;
      const subscription = { unsubscribe: () => {}, failed: false };
      spinSubscriptions.set(id, subscription);
      subscription.unsubscribe = watchSpinEvent(
        id,
        (event) => {
          if (
            !allowed() ||
            !active ||
            spinSubscriptions.get(id) !== subscription
          )
            return;
          useHistoryStore.getState().updateSpinEvent(id, event);
          try {
            cacheSpinEvent(uid, id, event);
          } catch {
            showErrorToast(t("spinSaveFailed"));
          }
        },
        (error) => {
          if (
            !allowed() ||
            !active ||
            spinSubscriptions.get(id) !== subscription
          )
            return;
          subscription.failed = true;
          showErrorToast(error.message);
        },
      );
    }
  };
  const detachSpinEvents = () => {
    for (const subscription of spinSubscriptions.values())
      subscription.unsubscribe();
    spinSubscriptions.clear();
  };
  const attachMessages = () => {
    messagesFailed = false;
    unsubscribeMessages();
    const generation = ++messageGeneration;
    messagesAttached = true;
    let first = true;
    unsubscribeMessages = watchMessages(
      sync,
      (next) => {
        if (!allowed() || generation !== messageGeneration) return false;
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
        attachSpinEvents();
        try {
          if (!cacheMessages(uid, next.messages, next)) return false;
          sync = { ...sync, initialized: true, cursor: next.cursor };
          return true;
        } catch {
          showErrorToast(t("historySaveFailed"));
          return false;
        }
      },
      (error) => {
        if (cancelled || generation !== messageGeneration) return;
        messagesFailed = true;
        if (!allowed()) return;
        showErrorToast(error.message);
        set({ loading: false });
      },
    );
  };
  if (active) {
    attachMessages();
    attachSpinEvents();
  }
  const appState = AppState.addEventListener("change", (state) => {
    active = state === "active";
    if (state !== "active") {
      ++messageGeneration;
      if (messagesAttached) unsubscribeMessages();
      messagesAttached = false;
      unsubscribeMessages = () => {};
      detachSpinEvents();
      return;
    }
    if (!allowed()) return;
    if (!messagesAttached || messagesFailed) attachMessages();
    attachSpinEvents();
  });
  return () => {
    cancelled = true;
    unsubscribeMessages();
    detachSpinEvents();
    appState.remove();
  };
}
