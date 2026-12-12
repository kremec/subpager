import { create } from "zustand";
import { combine } from "zustand/middleware";

import { getFirebase, type PushRegistration } from "@/pager/firebase";
import type { MessagePreferences } from "@/pager/types";

export const defaultPreferences: MessagePreferences = {
  showTestMessages: true,
  showVajaMessages: true,
  disabledRegions: [],
};

interface ConnectionState {
  preferences: MessagePreferences;
  uid: string | null;
  approved: boolean;
  ready: boolean;
  error: string | null;
  attempt: number;
  registration?: PushRegistration;
}

const initialState: ConnectionState = {
  preferences: defaultPreferences,
  uid: null,
  approved: false,
  ready: false,
  error: null,
  attempt: 0,
};

export const useConnectionStore = create(
  combine(initialState, (set, get) => {
    const hasAccess = (uid: string) =>
      get().approved &&
      get().uid === uid &&
      getFirebase().auth.currentUser?.uid === uid;
    return {
      hasAccess,
      retry: () => set({ error: null, attempt: get().attempt + 1 }),
      getPushRegistration: (uid: string) =>
        hasAccess(uid) ? get().registration : undefined,
      confirmPushRegistration: (
        uid: string,
        registration: PushRegistration,
      ) => {
        // A write acknowledgement can arrive before its listener snapshot.
        if (hasAccess(uid)) set({ registration });
      },
    };
  }),
);
