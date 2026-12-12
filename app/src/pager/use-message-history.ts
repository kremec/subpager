import { useMemo } from "react";

import type { PagerMessage, SpinEvent } from "@/pager/types";
import { useConnectionStore } from "@/stores/connection-store";
import { useHistoryStore } from "@/stores/history-store";
import { regionOf, showsContent } from "@shared/message-filters";

export function useMessageHistory() {
  const {
    uid,
    hasAccess,
    approved,
    showTestMessages,
    showVajaMessages,
    disabledRegions,
  } = useConnectionStore();
  const {
    uid: historyUid,
    messages,
    spinEvents,
    loading,
    syncVersion,
  } = useHistoryStore();
  const visible = approved && !!uid && historyUid === uid && hasAccess(uid);
  const visibleMessages = useMemo(() => {
    if (!visible) return [];
    const filtered: PagerMessage[] = [];
    for (const message of messages) {
      if (
        !showsContent(message.content, { showTestMessages, showVajaMessages })
      )
        continue;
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
  }, [visible, messages, showTestMessages, showVajaMessages, disabledRegions]);
  return useMemo(
    () => ({
      messages: visibleMessages,
      spinEvents: visible ? spinEvents : new Map<string, SpinEvent>(),
      loading: visible && loading,
      syncVersion,
    }),
    [visible, visibleMessages, spinEvents, loading, syncVersion],
  );
}
