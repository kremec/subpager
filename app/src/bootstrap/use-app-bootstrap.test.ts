import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { EffectCallback } from "react";

import type { MessagePreferences } from "@/pager/types";

interface MemberSnapshot {
  metadata: { fromCache: boolean; hasPendingWrites?: boolean };
  data: () =>
    | ({
        approved: boolean;
        expoPushToken?: string | null;
        androidPagerRows?: boolean;
      } & Partial<MessagePreferences>)
    | undefined;
}
interface TestAuth {
  currentUser: { uid: string } | null;
  authStateReady: () => Promise<void>;
}
const react = await import("react");
const effects: EffectCallback[] = [];
let cleanup: (() => void) | undefined;
let authListener: ((user: { uid: string } | null) => void) | undefined;
let memberListener: ((snapshot: MemberSnapshot) => void) | undefined;
let memberError: ((error: Error) => void) | undefined;
let authReady: (() => Promise<void>) | undefined;
let cachedUid: string | null = null;
let savedPreferences: MessagePreferences = {
  showTestMessages: true,
  showVajaMessages: true,
  disabledRegions: [],
};
let cacheFailure = false;
let signInFailure = false;
let memberSubscriptions = 0;
let dismissed = 0;
let cleared = 0;
let signIns = 0;
const errors: string[] = [];
const cacheWrites: [string, boolean][] = [];
const subscriptions: string[] = [];
const auth: TestAuth = {
  currentUser: { uid: "firebase-device" },
  authStateReady: async () => {
    await authReady?.();
  },
};

mock.module("react", () => ({
  ...react,
  useEffect: (effect: EffectCallback) => effects.push(effect),
  default: {
    ...react.default,
    useSyncExternalStore: (_subscribe: object, read: () => object) => read(),
    useDebugValue: () => {},
    useCallback: <T>(callback: T) => callback,
  },
}));
mock.module("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
}));
mock.module("firebase/auth", () => ({
  onAuthStateChanged: (_auth: TestAuth, listener: typeof authListener) => {
    authListener = listener;
    listener?.(auth.currentUser);
    return () => {
      authListener = undefined;
    };
  },
  signInAnonymously: async () => {
    signIns++;
    if (signInFailure) throw new Error("Cannot sign in");
    auth.currentUser = { uid: "new-firebase-device" };
  },
}));
mock.module("firebase/firestore", () => ({
  doc: (_database: object, collection: string, uid: string) => ({
    collection,
    uid,
  }),
  onSnapshot: (
    document: { collection: string; uid: string },
    _options: object,
    success: typeof memberListener,
    failure: typeof memberError,
  ) => {
    memberSubscriptions++;
    subscriptions.push(`${document.collection}/${document.uid}`);
    memberListener = success;
    memberError = failure;
    return () => {};
  },
}));
mock.module("@/pager/firebase", () => ({
  getFirebase: () => ({ auth, database: {} }),
}));
mock.module("expo-notifications", () => ({
  dismissAllNotificationsAsync: async () => {
    dismissed++;
  },
  clearLastNotificationResponseAsync: async () => {
    cleared++;
  },
}));
mock.module("@/db/client", () => ({ initializeDatabase: async () => {} }));
mock.module("@/pager/history-sync", () => ({ startHistory: () => {} }));
mock.module("@/db/repositories/pager-repository", () => ({
  cachedMessagePreferences: () => savedPreferences,
  cacheMessagePreferences: (_uid: string, preferences: MessagePreferences) => {
    savedPreferences = preferences;
  },
  cachedApproval: (uid: string) => {
    if (cacheFailure) throw new Error("Cache unavailable");
    return uid === cachedUid;
  },
  cacheApproval: (uid: string, approved: boolean) => {
    if (cacheFailure) throw new Error("Cache unavailable");
    cacheWrites.push([uid, approved]);
    if (approved) cachedUid = uid;
    else if (cachedUid === uid) cachedUid = null;
  },
}));
mock.module("@/components/ui/toast", () => ({
  showErrorToast: (message: string) => errors.push(message),
}));
const { useConnectionStore } = await import("@/stores/connection-store");
const { useAppBootstrap } = await import("@/bootstrap/use-app-bootstrap");

function render() {
  effects.length = 0;
  // oxlint-disable-next-line react-hooks/rules-of-hooks -- Capture the bootstrap effects without a native renderer.
  useAppBootstrap();
  return useConnectionStore.getState();
}
async function settle() {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}
async function initialize() {
  render();
  const result = effects[0]!();
  if (typeof result === "function") cleanup = result;
  await settle();
  return render();
}
function member(approved: boolean, fromCache = false) {
  memberListener?.({ metadata: { fromCache }, data: () => ({ approved }) });
}

beforeEach(() => {
  useConnectionStore.setState(useConnectionStore.getInitialState(), true);
  errors.length = 0;
  cacheWrites.length = 0;
  subscriptions.length = 0;
  auth.currentUser = { uid: "firebase-device" };
  cachedUid = null;
  savedPreferences = {
    showTestMessages: true,
    showVajaMessages: true,
    disabledRegions: [],
  };
  cacheFailure = false;
  signInFailure = false;
  memberSubscriptions = 0;
  dismissed = 0;
  cleared = 0;
  signIns = 0;
  authReady = undefined;
  authListener = undefined;
  memberListener = undefined;
  memberError = undefined;
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

test("persisted Firebase identity loads before subscribing to the matching user approval", async () => {
  let finish = () => {};
  authReady = () =>
    new Promise<void>((resolve) => {
      finish = resolve;
    });
  const initial = await initialize();
  expect(initial.ready).toBe(false);
  expect(memberSubscriptions).toBe(0);
  finish();
  await settle();
  expect(render().uid).toBe("firebase-device");
  expect(signIns).toBe(0);
  expect(memberSubscriptions).toBe(1);
  expect(subscriptions).toEqual(["users/firebase-device"]);
});

test("only a matching previously approved identity has offline access", async () => {
  cachedUid = "firebase-device";
  expect(await initialize()).toMatchObject({
    uid: "firebase-device",
    approved: true,
  });
  member(false, true);
  expect(render().approved).toBe(true);
  expect(cacheWrites).toEqual([]);
  auth.currentUser = { uid: "different-device" };
  expect(render().hasAccess("firebase-device")).toBe(false);
  authListener?.(auth.currentUser);
  expect(render().approved).toBe(false);
  expect(cachedUid).toBe("firebase-device");
});

test("old Convex cache cannot approve a Firebase identity", async () => {
  cachedUid = "old-convex-device";
  expect((await initialize()).approved).toBe(false);
  member(true, true);
  expect(render().approved).toBe(false);
  member(true);
  expect(render()).toMatchObject({ uid: "firebase-device", approved: true });
  expect(cacheWrites).toEqual([["firebase-device", true]]);
});

test("server revocation clears offline approval and dismisses notifications", async () => {
  cachedUid = "firebase-device";
  await initialize();
  member(false);
  const value = render();
  expect(value.approved).toBe(false);
  expect(value.hasAccess("firebase-device")).toBe(false);
  expect(cachedUid).toBeNull();
  expect(cacheWrites).toEqual([["firebase-device", false]]);
  expect([dismissed, cleared]).toEqual([1, 1]);
});

test("late member callbacks cannot write cache after an identity change or cleanup", async () => {
  await initialize();
  const oldCallback = memberListener;
  auth.currentUser = { uid: "replacement-device" };
  authListener?.(auth.currentUser);
  oldCallback?.({
    metadata: { fromCache: false },
    data: () => ({ approved: true }),
  });
  expect(cacheWrites).toEqual([]);
  const latestCallback = memberListener;
  cleanup?.();
  cleanup = undefined;
  latestCallback?.({
    metadata: { fromCache: false },
    data: () => ({ approved: true }),
  });
  expect(cacheWrites).toEqual([]);
});

test("member failures use the error toast while keeping matching saved approval", async () => {
  cachedUid = "firebase-device";
  await initialize();
  memberError?.(new Error("Approval unavailable"));
  const value = render();
  effects[1]!();
  expect(value).toMatchObject({ uid: "firebase-device", approved: true });
  expect(value.error).toBe("Approval unavailable");
  expect(errors).toEqual(["Approval unavailable"]);
});

test("cache failures do not block live approval and revocation", async () => {
  cacheFailure = true;
  await initialize();
  member(true);
  expect(render().approved).toBe(true);
  member(false);
  expect(render().approved).toBe(false);
  expect(errors).toContain("Could not read saved device approval.");
  expect(errors).toContain(
    "Could not clear saved history. Offline history may remain on this device.",
  );
});

test("new anonymous identities require approval and sign-in failures stay retryable", async () => {
  auth.currentUser = null;
  signInFailure = true;
  const failed = await initialize();
  expect(failed.ready).toBe(true);
  expect(failed.error).toBe("Cannot sign in");
  expect(memberSubscriptions).toBe(0);
  cleanup?.();
  signInFailure = false;
  const recovered = await initialize();
  expect(recovered.uid).toBe("new-firebase-device");
  expect(recovered.approved).toBe(false);
  expect(signIns).toBe(2);
});

test("cleanup during auth hydration prevents subscriptions and state updates", async () => {
  let finish = () => {};
  authReady = () =>
    new Promise<void>((resolve) => {
      finish = resolve;
    });
  await initialize();
  cleanup?.();
  cleanup = undefined;
  finish();
  await settle();
  expect(render().uid).toBeNull();
  expect(memberSubscriptions).toBe(0);
});

test("the existing user snapshot provides an identity-scoped push registration without a separate read", async () => {
  cachedUid = "firebase-device";
  await initialize();
  expect(render().registration).toBeUndefined();
  memberListener?.({
    metadata: { fromCache: false },
    data: () => ({
      approved: true,
      expoPushToken: "ExpoPushToken[existing]",
      androidPagerRows: true,
    }),
  });
  expect(render().registration).toBeDefined();
  expect(render().getPushRegistration("firebase-device")).toEqual({
    expoPushToken: "ExpoPushToken[existing]",
    androidPagerRows: true,
  });
  memberListener?.({
    metadata: { fromCache: false },
    data: () => ({ approved: true, expoPushToken: null }),
  });
  expect(render().getPushRegistration("firebase-device")).toEqual({
    expoPushToken: null,
    androidPagerRows: false,
  });
  expect(memberSubscriptions).toBe(1);
  auth.currentUser = { uid: "another-device" };
  expect(render().getPushRegistration("firebase-device")).toBeUndefined();
});

test("acknowledged tokens deduplicate before listener delivery and later server clearing stays visible", async () => {
  await initialize();
  member(true);
  const value = render();
  const registration = {
    expoPushToken: "ExpoPushToken[acknowledged]",
    androidPagerRows: true,
  };
  value.confirmPushRegistration("firebase-device", registration);
  expect(value.getPushRegistration("firebase-device")).toEqual(registration);
  member(true);
  expect(render().getPushRegistration("firebase-device")).toEqual({
    expoPushToken: null,
    androidPagerRows: false,
  });
  auth.currentUser = { uid: "replacement-device" };
  value.confirmPushRegistration("firebase-device", registration);
  expect(value.getPushRegistration("firebase-device")).toBeUndefined();
});

test("message preferences load offline, follow confirmed user snapshots and reset for a different identity", async () => {
  cachedUid = "firebase-device";
  savedPreferences = {
    showTestMessages: false,
    showVajaMessages: true,
    disabledRegions: ["Koper"],
  };
  expect((await initialize()).showTestMessages).toBe(false);
  expect(render().disabledRegions).toEqual(["Koper"]);
  memberListener?.({
    metadata: { fromCache: false },
    data: () => ({
      approved: true,
      showTestMessages: true,
      showVajaMessages: false,
      disabledRegions: ["Ljubljana", "unknown"],
    }),
  });
  expect(render().showTestMessages).toBe(true);
  expect(render().showVajaMessages).toBe(false);
  expect(render().disabledRegions).toEqual(["Ljubljana", "unknown"]);
  expect(savedPreferences).toEqual({
    showTestMessages: true,
    showVajaMessages: false,
    disabledRegions: ["Ljubljana", "unknown"],
  });
  member(true);
  expect(render().showVajaMessages).toBe(true);
  expect(render().disabledRegions).toEqual([]);
  auth.currentUser = { uid: "another-device" };
  savedPreferences = {
    showTestMessages: true,
    showVajaMessages: true,
    disabledRegions: [],
  };
  authListener?.(auth.currentUser);
  expect(render().showTestMessages).toBe(true);
  expect(render().showVajaMessages).toBe(true);
});

test("local preference writes update immediately without changing approval or token and rejected writes roll back", async () => {
  await initialize();
  memberListener?.({
    metadata: { fromCache: false },
    data: () => ({
      approved: true,
      expoPushToken: "ExpoPushToken[registered]",
      androidPagerRows: true,
    }),
  });
  memberListener?.({
    metadata: { fromCache: true, hasPendingWrites: true },
    data: () => ({
      approved: false,
      expoPushToken: null,
      showTestMessages: false,
      disabledRegions: ["Koper"],
    }),
  });
  expect(render().showTestMessages).toBe(false);
  expect(render().showVajaMessages).toBe(true);
  expect(render().disabledRegions).toEqual(["Koper"]);
  expect(render().approved).toBe(true);
  expect(render().getPushRegistration("firebase-device")).toEqual({
    expoPushToken: "ExpoPushToken[registered]",
    androidPagerRows: true,
  });
  expect(savedPreferences).toEqual({
    showTestMessages: true,
    showVajaMessages: true,
    disabledRegions: [],
  });
  memberListener?.({
    metadata: { fromCache: false, hasPendingWrites: true },
    data: () => ({
      approved: true,
      showTestMessages: false,
      showVajaMessages: false,
      disabledRegions: ["Koper"],
    }),
  });
  expect(render().showTestMessages).toBe(false);
  expect(render().showVajaMessages).toBe(false);
  member(true);
  expect(render().disabledRegions).toEqual([]);
  expect(render().showTestMessages).toBe(true);
  expect(render().showVajaMessages).toBe(true);
});
