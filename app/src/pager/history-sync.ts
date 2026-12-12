import { AppState } from "react-native";

import { showErrorToast } from "@/components/ui/toast";
import {
  cachedHistory,
  cacheMessages,
  cacheSpinEvent,
} from "@/db/repositories/pager-repository";
import { watchMessages, watchSpinEvent } from "@/pager/firebase";
import type { PagerMessage } from "@/pager/types";
import { useConnectionStore } from "@/stores/connection-store";
import { useHistoryStore } from "@/stores/history-store";
import { t } from "@/translation/use-translation";

export function startHistory(uid: string | null) {
  const { hasAccess } = useConnectionStore.getState();
  const set = useHistoryStore.setState;
  let cancelled = false;
  const allowed = () => !cancelled && !!uid && hasAccess(uid);
  let saved;
  if (uid && hasAccess(uid)) {
    try {
      saved = cachedHistory(uid);
    } catch {
      showErrorToast(t("historyReadFailed"));
    }
  }
  const messages = saved?.messages ?? [];
  let cursor = saved?.cursor;
  set({
    uid,
    messages,
    spinEvents: new Map(saved?.spinEvents.map((event) => [event.id, event])),
    loading: !!uid && !cursor,
    syncVersion: 0,
  });
  if (!uid) return;

  let unsubscribeMessages: (() => void) | undefined;
  let messageGeneration = 0;
  let active = AppState.currentState === "active";
  const currentMessages = new Map<string, PagerMessage>(
    messages.map((message) => [message.id, message]),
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
    const generation = ++messageGeneration;
    let first = true;
    unsubscribeMessages = watchMessages(
      cursor,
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
          if (!cacheMessages(uid, next)) return false;
          cursor = next.cursor;
          return true;
        } catch {
          showErrorToast(t("historySaveFailed"));
          return false;
        }
      },
      (error) => {
        if (cancelled || generation !== messageGeneration) return;
        unsubscribeMessages = undefined;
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
      unsubscribeMessages?.();
      unsubscribeMessages = undefined;
      detachSpinEvents();
      return;
    }
    if (!allowed()) return;
    if (!unsubscribeMessages) attachMessages();
    attachSpinEvents();
  });
  return () => {
    cancelled = true;
    unsubscribeMessages?.();
    detachSpinEvents();
    appState.remove();
  };
}
