import { type RefObject, useMemo, useRef, useState } from "react";

import { type LegendListRef } from "@legendapp/list/react-native";

import type { PagerMessage, SpinEvent } from "@/pager/types";
import {
  indexMessages,
  searchMessages,
} from "@/screens/history/search-messages";

export interface MessageListOptions {
  messages: PagerMessage[];
  spinEvents: ReadonlyMap<string, SpinEvent>;
  query?: string;
  listRef: RefObject<LegendListRef | null>;
  onScrollBeginDrag?: () => void;
}

export function useMessageList(options: MessageListOptions) {
  const {
    messages,
    spinEvents,
    query,
    listRef: list,
    onScrollBeginDrag,
  } = options;
  const [scrollScope, setScrollScope] = useState({ query });
  // Revisiting a query starts a new scroll history.
  if (scrollScope.query !== query) setScrollScope({ query });
  const [backToTopScope, setBackToTopScope] = useState<typeof scrollScope>();
  const previousScroll = useRef({ scope: scrollScope, y: 0 });

  const searching = query !== undefined;
  const index = useMemo(
    () => (searching ? indexMessages(messages, spinEvents) : undefined),
    [messages, spinEvents, searching],
  );
  const filtered = useMemo(
    () => (index && query?.trim() ? searchMessages(index, query) : messages),
    [messages, index, query],
  );
  const onScroll = () => {
    const state = list.current?.getState();
    if (!state) return;
    const previous = previousScroll.current;
    const delta =
      state.scroll - (previous.scope === scrollScope ? previous.y : 0);
    if (state.scroll <= state.scrollLength * 2) setBackToTopScope(undefined);
    else if (Math.abs(delta) > 2)
      setBackToTopScope(delta < 0 ? scrollScope : undefined);
    if (Math.abs(delta) > 2)
      previousScroll.current = { scope: scrollScope, y: state.scroll };
  };
  const onViewableItemsChanged = () => {
    const state = list.current?.getState();
    if (state && state.scroll <= state.scrollLength * 2) {
      previousScroll.current = { scope: scrollScope, y: state.scroll };
      setBackToTopScope(undefined);
    }
  };

  return {
    showBackToTop: backToTopScope === scrollScope && filtered.length > 0,
    scrollToTop: () =>
      list.current?.scrollToIndex({ index: 0, animated: false }),
    listProps: {
      ref: list,
      data: filtered,
      extraData: spinEvents,
      keyExtractor: (message: PagerMessage) => message.id,
      onViewableItemsChanged,
      onScroll,
      onScrollBeginDrag,
      maintainVisibleContentPosition: query === undefined,
    },
  };
}
