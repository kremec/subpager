import { type RefObject, useEffect, useRef, useState } from "react";

import { type LegendListRef } from "@legendapp/list/react-native";

import { formatPagerText } from "@/pager/format-message";
import type { PagerMessage } from "@/pager/types";

export interface FeedListOptions {
  items: PagerMessage[];
  query?: string;
  listRef?: RefObject<LegendListRef | null>;
  synced?: boolean;
}

const normalize = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const messageText = (message: PagerMessage) => {
  const { receptions, content, spinEvent } = message;
  return [
    ...receptions.flatMap(({ ric, unitName }) => [ric, unitName]),
    formatPagerText(content),
    spinEvent?.title,
    spinEvent?.description,
    spinEvent?.municipality,
    spinEvent?.category,
  ].join(" ");
};

export function useFeedList(options: FeedListOptions) {
  const { items, query, listRef, synced } = options;
  const localList = useRef<LegendListRef>(null);
  const list = listRef ?? localList;
  const terms = normalize(query ?? "")
    .split(/\s+/)
    .filter(Boolean);
  const rows = terms.length
    ? items.filter((item) => {
        const text = normalize(messageText(item));
        return terms.every((term) => text.includes(term));
      })
    : items;
  const [scrollScope, setScrollScope] = useState({ query });
  // Revisiting a query starts a new scroll history.
  if (scrollScope.query !== query) setScrollScope({ query });
  const [backToTopScope, setBackToTopScope] = useState<typeof scrollScope>();
  const previousScroll = useRef({ scope: scrollScope, y: 0 });

  const dragged = useRef(false);
  useEffect(() => {
    // The first online batch can prepend calls to the offline feed.
    if (synced && !dragged.current)
      void list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [list, synced]);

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
    showBackToTop: backToTopScope === scrollScope && rows.length > 0,
    scrollToTop: () =>
      list.current?.scrollToIndex({ index: 0, animated: false }),
    listProps: {
      ref: list,
      data: rows,
      keyExtractor: (message: PagerMessage) => message.id,
      onViewableItemsChanged,
      onScroll,
      onScrollBeginDrag: () => {
        dragged.current = true;
      },
      maintainVisibleContentPosition: query === undefined,
    },
  };
}
