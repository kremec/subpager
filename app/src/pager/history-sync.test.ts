import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { DependencyList } from "react";

import type {
  CachedSync,
  MessageChanges,
  PagerMessage,
  SpinEvent,
} from "@/pager/types";

interface HistoryValue {
  messages: PagerMessage[];
  spinEvents: ReadonlyMap<string, SpinEvent>;
  loading: boolean;
  syncVersion: number;
}
const react = await import("react");
const memos: {
  dependencies: DependencyList;
  value: PagerMessage[] | HistoryValue;
}[] = [];
let memoIndex = 0;
let cleanup: (() => void) | undefined;
let foreground: ((state: string) => void) | undefined;
let allowed = true;
let uid = "test-device";
let showTestMessages = true;
let showVajaMessages = true;
let disabledRegions: string[] = [];
let saved: PagerMessage[] | null = null;
let cacheFailure = false;
const savedMessages: PagerMessage[][] = [];
let savedSpinEvents: SpinEvent[] = [];
const savedSpinReports: (SpinEvent | null)[] = [];
const spinAttached: string[] = [];
const spinDetached: string[] = [];
const spinCallbacks = new Map<string, (event: SpinEvent | null) => void>();
let messagesAttached = 0;
let messagesDetached = 0;
let onMessages: ((messages: PagerMessage[]) => void) | undefined;
let messagesError: ((error: Error) => void) | undefined;
const errors: string[] = [];
const queries: CachedSync[] = [];
let batchCursor = { seconds: 100, nanoseconds: 1 };

mock.module("react", () => ({
  ...react,
  default: {
    ...react.default,
    useSyncExternalStore: (_subscribe: object, read: () => object) => read(),
    useDebugValue: () => {},
    useCallback: <T>(callback: T) => callback,
  },
  useMemo: <T extends PagerMessage[] | HistoryValue>(
    factory: () => T,
    dependencies: DependencyList,
  ) => {
    const index = memoIndex++;
    const previous = memos[index];
    if (
      !previous ||
      dependencies.some(
        (value, index) => !Object.is(value, previous.dependencies[index]),
      )
    ) {
      memos[index] = { dependencies, value: factory() };
    }
    return memos[index]!.value as T;
  },
}));
mock.module("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: (_event: string, listener: (state: string) => void) => {
      foreground = listener;
      return { remove: () => (foreground = undefined) };
    },
  },
}));
const connection = () => ({
  uid,
  approved: allowed,
  hasAccess: (value: string) => allowed && value === uid,
  showTestMessages,
  showVajaMessages,
  disabledRegions,
});
mock.module("@/stores/connection-store", () => ({
  useConnectionStore: Object.assign(connection, { getState: connection }),
}));
mock.module("@/db/repositories/pager-repository", () => ({
  cachedSpinEvents: () => savedSpinEvents,
  cacheSpinEvent: (_uid: string, _id: string, event: SpinEvent | null) => {
    savedSpinReports.push(event);
    return true;
  },
  cachedMessages: () => {
    if (cacheFailure) throw new Error("Cache unavailable");
    return saved;
  },
  cachedSync: () => ({
    initialized: false,
    cursor: { seconds: 0, nanoseconds: 0 },
  }),
  cacheMessages: (_uid: string, messages: PagerMessage[]) => {
    if (cacheFailure) throw new Error("Cache unavailable");
    savedMessages.push(messages);
    return true;
  },
}));
mock.module("@/pager/firebase", () => ({
  watchSpinEvent: (id: string, success: (event: SpinEvent | null) => void) => {
    spinAttached.push(id);
    spinCallbacks.set(id, success);
    return () => spinDetached.push(id);
  },
  watchMessages: (
    sync: CachedSync,
    success: (changes: MessageChanges) => boolean,
    failure: (error: Error) => void,
  ) => {
    queries.push(sync);
    messagesAttached++;
    onMessages = (messages) =>
      success({ messages, removedIds: [], cursor: batchCursor, reset: false });
    messagesError = failure;
    return () => messagesDetached++;
  },
}));
mock.module("@/components/ui/toast", () => ({
  showErrorToast: (message: string) => errors.push(message),
}));

const { startHistory } = await import("@/pager/history-sync");
const { useMessageHistory } = await import("@/pager/use-message-history");
function render() {
  memoIndex = 0;
  // oxlint-disable-next-line react-hooks/rules-of-hooks -- Read the real store through the screen hook.
  return useMessageHistory();
}
const message: PagerMessage = {
  id: "native-message-id",
  receptions: [{ ric: 123, time: "2026-10-08T10:00:00Z", unitName: "Golo" }],
  function: 0,
  type: "alpha",
  content: "GORI V ŠOLI GOLO",
};

beforeEach(() => {
  memos.length = 0;
  allowed = true;
  showTestMessages = true;
  showVajaMessages = true;
  disabledRegions = [];
  uid = "test-device";
  saved = null;
  cacheFailure = false;
  savedMessages.length = 0;
  savedSpinEvents = [];
  savedSpinReports.length = 0;
  spinAttached.length = 0;
  spinDetached.length = 0;
  spinCallbacks.clear();
  messagesAttached = 0;
  messagesDetached = 0;
  errors.length = 0;
  queries.length = 0;
  batchCursor = { seconds: 100, nanoseconds: 1 };
  cleanup = startHistory(allowed ? uid : null);
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

test("live query updates replace messages and include later locations", () => {
  onMessages?.([message]);
  expect(render().messages).toEqual([message]);
  onMessages?.([{ ...message, location: "ŠOLI GOLO" }]);
  const history = render();
  expect(history.messages[0]?.location).toBe("ŠOLI GOLO");
  expect(history.loading).toBe(false);
  expect(savedMessages.at(-1)?.[0]?.location).toBe("ŠOLI GOLO");
});

test("unrelated connection updates preserve history and message references", () => {
  onMessages?.([message]);
  const history = render();

  expect(render()).toBe(history);
});

test("preferences hide case-insensitive substrings independently and restore events without changing the cache", () => {
  const messages = [
    message,
    {
      ...message,
      id: "test",
      content: "TEST - MESEČNI- prejem javi poveljniku",
    },
    { ...message, id: "vaja", content: "PredVAJAmi pager" },
    { ...message, id: "both", content: "TeSt VAjA" },
  ];
  onMessages?.(messages);
  expect(render().messages).toHaveLength(4);
  showTestMessages = false;
  expect(render().messages.map((item) => item.id)).toEqual([
    "vaja",
    message.id,
  ]);
  showTestMessages = true;
  showVajaMessages = false;
  expect(render().messages.map((item) => item.id)).toEqual([
    "test",
    message.id,
  ]);
  showTestMessages = false;
  expect(render().messages).toEqual([message]);
  showTestMessages = true;
  showVajaMessages = true;
  expect(render().messages).toHaveLength(4);
  expect(savedMessages).toEqual([messages]);
  expect(messagesAttached).toBe(1);
});

test("region filters hide individual units and order calls by the last visible reception without losing cached data", () => {
  const koper = { ric: 1, region: "Koper", time: "2026-10-08T10:00:00Z" };
  const celje = { ric: 2, region: "Celje", time: "2026-10-08T11:00:00Z" };
  const ljubljana = {
    ric: 3,
    region: "Ljubljana",
    time: "2026-10-08T12:00:00Z",
  };
  const mixed = { ...message, id: "mixed", receptions: [koper, ljubljana] };
  const other = { ...message, id: "other", receptions: [celje] };
  const messages = [
    mixed,
    other,
    { ...message, id: "hidden", receptions: [ljubljana] },
    { ...message, id: "legacy", receptions: [{ ric: 4, time: koper.time }] },
    { ...message, id: "test", content: "TEST", receptions: [koper] },
    { ...message, id: "drill", content: "VAJA", receptions: [celje] },
  ];
  onMessages?.(messages);
  disabledRegions = ["Ljubljana", "unknown"];
  showTestMessages = false;
  showVajaMessages = false;
  expect(render().messages).toEqual([other, { ...mixed, receptions: [koper] }]);
  disabledRegions = ["Koper", "Celje", "Ljubljana", "unknown"];
  expect(render().messages).toEqual([]);
  disabledRegions = [];
  expect(render().messages[0]).toEqual(mixed);
  expect(render().messages).toHaveLength(4);
  expect(savedMessages).toEqual([messages]);
  expect(messagesAttached).toBe(1);
});

test("a later reception moves an old event above newer events", () => {
  const newer: PagerMessage = {
    ...message,
    id: "newer-event",
    receptions: [{ ric: 456, time: "2026-10-08T11:00:00Z" }],
  };
  const updated: PagerMessage = {
    ...message,
    receptions: [
      ...message.receptions,
      { ric: 123, time: "2026-10-09T12:00:00Z" },
    ],
  };
  onMessages?.([updated, newer]);
  expect(render().messages).toEqual([updated, newer]);
});

test("saved history remains visible until confirmed cloud data arrives", () => {
  cleanup?.();
  cleanup = undefined;
  saved = [message];
  cleanup = startHistory(allowed ? uid : null);
  expect(render().messages).toEqual([message]);
  expect(render().loading).toBe(false);
  expect(messagesAttached).toBe(2);
});

test("unapproved devices do not subscribe to history", () => {
  cleanup?.();
  cleanup = undefined;
  allowed = false;
  cleanup = startHistory(null);
  expect(messagesAttached).toBe(1);
  expect(render().messages).toEqual([]);
});

test("foreground keeps the healthy live subscription attached", () => {
  foreground?.("active");
  foreground?.("active");
  expect(messagesAttached).toBe(1);
  expect(messagesDetached).toBe(0);
});

test("sync version changes only for the first message batch after subscribing", () => {
  expect(render().syncVersion).toBe(0);
  onMessages?.([message]);
  expect(render().syncVersion).toBe(1);
  onMessages?.([{ ...message, id: "live-message" }]);
  expect(render().syncVersion).toBe(1);

  const lateMessages = onMessages;
  foreground?.("background");
  lateMessages?.([message]);
  expect(render().syncVersion).toBe(1);
  foreground?.("active");
  onMessages?.([]);
  expect(render().syncVersion).toBe(2);
  onMessages?.([message]);
  expect(render().syncVersion).toBe(2);
});

test("query failures show toasts and retry on foreground", () => {
  messagesError?.(new Error("History unavailable"));
  expect(render().loading).toBe(false);
  expect(errors).toEqual(["History unavailable"]);
  foreground?.("active");
  expect(messagesAttached).toBe(2);
  onMessages?.([message]);
  expect(render().messages).toEqual([message]);
});

test("revocation hides history immediately and cleanup blocks late callbacks", () => {
  onMessages?.([message]);
  allowed = false;
  expect(render().messages).toEqual([]);
  foreground?.("active");
  cleanup?.();
  cleanup = undefined;
  cleanup = startHistory(null);
  allowed = true;
  onMessages?.([message]);
  expect(render().messages).toEqual([]);
  expect(foreground).toBeUndefined();
  expect(messagesDetached).toBe(1);
  expect(savedMessages).toEqual([[message]]);
});

test("cache failures do not prevent live query updates", () => {
  cleanup?.();
  cacheFailure = true;
  cleanup = startHistory(allowed ? uid : null);
  onMessages?.([message]);
  expect(render().messages).toEqual([message]);
  expect(render().loading).toBe(false);
  expect(errors).toContain("Could not read saved history.");
  expect(errors).toContain("Could not save message history.");
});

test("approved identity changes hide previous history before the replacement effect runs", () => {
  onMessages?.([message]);
  expect(render().messages).toEqual([message]);
  const previousMessages = onMessages;
  uid = "replacement-device";
  const replacement = { ...message, id: "replacement-message-id" };
  saved = [replacement];
  const beforeEffect = render();
  expect(beforeEffect.messages).toEqual([]);
  previousMessages?.([message]);
  expect(savedMessages).toEqual([[message]]);
  cleanup?.();
  cleanup = startHistory(uid);
  const afterEffect = render();
  expect(afterEffect.messages).toEqual([replacement]);
});

test("background pauses history, then resumes from the last saved cursor", () => {
  onMessages?.([message]);
  const lateMessages = onMessages;
  foreground?.("background");
  expect(messagesDetached).toBe(1);
  lateMessages?.([{ ...message, location: "Late callback" }]);
  expect(render().messages[0]?.location).toBeUndefined();
  foreground?.("active");
  expect(queries.at(-1)?.cursor).toEqual(batchCursor);
  expect(queries.at(-1)?.initialized).toBe(true);
  foreground?.("active");
  expect(messagesAttached).toBe(2);
});

test("cache failure leaves the resume cursor unchanged while keeping live history visible", () => {
  onMessages?.([message]);
  const savedCursor = batchCursor;
  cacheFailure = true;
  batchCursor = { seconds: 200, nanoseconds: 2 };
  onMessages?.([{ ...message, location: "Golo" }]);
  expect(render().messages[0]?.location).toBe("Golo");
  foreground?.("background");
  foreground?.("active");
  expect(queries.at(-1)?.cursor).toEqual(savedCursor);
});

const spinEvent: SpinEvent = {
  id: "472470",
  title: "Požar, eksplozija",
  description: "Gasilci so pogasili požar.",
  eventAt: "2026-10-08T10:00:00Z",
  municipality: "Ig",
};

test("only linked SPIN reports are watched once and their revisions update the cache", () => {
  expect(spinAttached).toEqual([]);
  const linked: PagerMessage = {
    ...message,
    spinEventId: spinEvent.id,
    spinMatchStatus: "provisional",
  };
  const second = { ...linked, id: "second-pager" };
  onMessages?.([linked, second]);
  expect(spinAttached).toEqual([spinEvent.id]);
  const history = render();
  expect(history.spinEvents.size).toBe(0);
  spinCallbacks.get(spinEvent.id)?.(spinEvent);
  const next = render();
  expect(next.messages).toBe(history.messages);
  expect(next.spinEvents.get(spinEvent.id)).toEqual(spinEvent);
  const revised = { ...spinEvent, description: "Updated public report." };
  spinCallbacks.get(spinEvent.id)?.(revised);
  expect(savedSpinReports.at(-1)).toEqual(revised);
  expect(render().spinEvents.get(spinEvent.id)?.description).toBe(
    revised.description,
  );
  onMessages?.([
    { ...linked, location: "GOLO", spinMatchStatus: "confirmed" },
    { ...second, spinMatchStatus: "confirmed" },
  ]);
  expect(spinAttached).toEqual([spinEvent.id]);
  expect(
    render().messages.every((item) => item.spinMatchStatus === "confirmed"),
  ).toBe(true);
  onMessages?.([
    { ...message, spinEventId: null },
    { ...second, spinEventId: null },
  ]);
  expect(spinDetached).toEqual([spinEvent.id]);
});

test("cached SPIN reports remain available offline and paused callbacks cannot replace them", () => {
  cleanup?.();
  saved = [{ ...message, spinEventId: spinEvent.id }];
  savedSpinEvents = [spinEvent];
  cleanup = startHistory(allowed ? uid : null);
  expect(render().spinEvents.get(spinEvent.id)).toEqual(spinEvent);
  const stale = spinCallbacks.get(spinEvent.id);
  foreground?.("background");
  stale?.({ ...spinEvent, description: "Stale callback." });
  expect(render().spinEvents.get(spinEvent.id)).toEqual(spinEvent);
  foreground?.("active");
  expect(spinAttached).toEqual([spinEvent.id, spinEvent.id]);
  stale?.({ ...spinEvent, description: "Old subscription after resume." });
  expect(render().spinEvents.get(spinEvent.id)).toEqual(spinEvent);
  allowed = false;
  spinCallbacks.get(spinEvent.id)?.({
    ...spinEvent,
    description: "After revocation.",
  });
  expect(render().spinEvents.size).toBe(0);
  expect(savedSpinReports).toEqual([]);
});
