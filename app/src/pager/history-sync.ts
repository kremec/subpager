import { AppState } from "react-native";

import { cacheMessages, syncCursor } from "@/db/repositories/pager-repository";
import { watchMessages } from "@/pager/firebase";
import { useConnectionStore } from "@/stores/connection-store";
import { t } from "@/translation/use-translation";

export function startHistory(uid: string) {
  let unsubscribe: (() => void) | undefined;
  const { hasAccess } = useConnectionStore.getState();

  function subscribe() {
    if (unsubscribe || !hasAccess(uid)) return;
    let cursor;
    try {
      cursor = syncCursor();
    } catch {
      useConnectionStore.setState({ error: t("historyReadFailed") });
      return;
    }
    unsubscribe = watchMessages(
      cursor,
      (changes) => {
        if (!hasAccess(uid)) return false;
        try {
          cacheMessages(changes);
          return true;
        } catch {
          useConnectionStore.setState({ error: t("historySaveFailed") });
          return false;
        }
      },
      (error) => {
        unsubscribe = undefined;
        if (hasAccess(uid))
          useConnectionStore.setState({ error: error.message });
      },
    );
  }

  if (AppState.currentState === "active") subscribe();
  const listener = AppState.addEventListener("change", (state) => {
    if (state === "active") return subscribe();
    unsubscribe?.();
    unsubscribe = undefined;
  });
  return () => {
    unsubscribe?.();
    listener.remove();
  };
}
