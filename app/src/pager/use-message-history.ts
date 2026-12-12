import { useMemo } from "react";

import type { PagerMessage, SpinEvent } from "@/pager/types";
import { useConnectionStore } from "@/stores/connection-store";
import { useHistoryStore } from "@/stores/history-store";
import { regionOf, showsContent } from "@shared/message-filters";

export function useMessageHistory() {
  const uid = useHistoryStore((state) => state.uid);
  const messages = useHistoryStore((state) => state.messages);
  const spinEvents = useHistoryStore((state) => state.spinEvents);
  const loading = useHistoryStore((state) => state.loading);
  const syncVersion = useHistoryStore((state) => state.syncVersion);
  const visible = useConnectionStore((state) => !!uid && state.hasAccess(uid));
  const preferences = useConnectionStore((state) => state.preferences);

  const visibleMessages = useMemo(() => {
    if (!visible) return [];
    const { disabledRegions } = preferences;
    const filtered: PagerMessage[] = [];
    for (const message of messages) {
      if (!showsContent(message.content, preferences)) continue;
      const receptions = disabledRegions.length
        ? message.receptions.filter(
            (row) => !disabledRegions.includes(regionOf(row)),
          )
        : message.receptions;
      if (!receptions.length) continue;
      filtered.push(
        receptions.length === message.receptions.length
          ? message
          : { ...message, receptions },
      );
    }
    return filtered.sort(
      (a, b) =>
        b.receptions.at(-1)!.time.localeCompare(a.receptions.at(-1)!.time) ||
        b.id.localeCompare(a.id),
    );
  }, [visible, messages, preferences]);
  return {
    messages: visibleMessages,
    spinEvents: visible ? spinEvents : new Map<string, SpinEvent>(),
    loading: visible && loading,
    syncVersion,
  };
}
