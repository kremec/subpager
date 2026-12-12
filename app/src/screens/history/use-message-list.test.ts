import type { LegendListRef } from "@legendapp/list/react-native";
import { expect, mock, test } from "bun:test";

import type { PagerMessage } from "@/pager/types";

const react = await import("react");
interface ScrollScope {
  query: string | undefined;
}
let scrollScope: ScrollScope | undefined;
let backToTopScope: ScrollScope | undefined;
let previousScroll: { current: { scope: ScrollScope; y: number } } | undefined;

Object.defineProperty(globalThis, "__DEV__", { value: false });
mock.module("react", () => ({
  ...react,
  useMemo: (compute: () => object) => compute(),
  useRef: (initial: { scope: ScrollScope; y: number }) =>
    (previousScroll ??= { current: initial }),
  useState: (initial?: ScrollScope) =>
    initial
      ? [
          (scrollScope ??= initial),
          (scope: ScrollScope) => {
            scrollScope = scope;
          },
        ]
      : [
          backToTopScope,
          (scope?: ScrollScope) => {
            backToTopScope = scope;
          },
        ],
}));
const { useMessageList } = await import("@/screens/history/use-message-list");

test("search results show Back to top on upward scroll and clear it at the top", () => {
  const message: PagerMessage = {
    id: "example",
    receptions: [],
    function: 0,
    type: "alpha",
    content: "Example dispatch",
  };
  let scroll = 0;
  const scrollToIndex = mock(async (_options: { index: number }) => {});
  const controls: Pick<LegendListRef, "getState" | "scrollToIndex"> = {
    getState: () =>
      ({ scroll, scrollLength: 100 }) as ReturnType<LegendListRef["getState"]>,
    scrollToIndex,
  };
  const listRef = { current: controls as LegendListRef };
  function render(query = "example") {
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- Exercise list events without a native renderer.
    return useMessageList({
      messages: [message],
      spinEvents: new Map(),
      query,
      listRef,
    });
  }

  const { listProps: props } = render();
  scroll = 300;
  props.onScroll();
  expect(render().showBackToTop).toBe(false);

  scroll = 285;
  props.onScroll();
  const list = render();
  expect(list.showBackToTop).toBe(true);
  list.scrollToTop();
  expect(scrollToIndex).toHaveBeenCalledWith({ index: 0, animated: false });

  scroll = 0;
  props.onViewableItemsChanged();
  expect(render().showBackToTop).toBe(false);

  scroll = 300;
  props.onScroll();
  scroll = 285;
  props.onScroll();
  expect(render().showBackToTop).toBe(true);

  // Resetting the search can change the list without a native scroll event.
  render("no match");
  scroll = 0;
  render("dispatch");
  expect(render("dispatch").showBackToTop).toBe(false);

  // A late event from the original result list must not activate a revisited query.
  render();
  expect(render().showBackToTop).toBe(false);
  scroll = 300;
  props.onScroll();
  scroll = 280;
  props.onScroll();
  expect(render().showBackToTop).toBe(false);
});
