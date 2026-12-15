import { create } from "zustand";
import { combine } from "zustand/middleware";

import { getFirebase } from "@/pager/firebase";
import { useSettingsStore } from "@/stores/settings-store";
import { connectionSchema } from "@/types/connection";

export const useConnectionStore = create(
  combine(connectionSchema.parse({}), (set, get) => ({
    retry: () => set({ error: null, attempt: get().attempt + 1 }),
    hasAccess: (uid: string) =>
      get().approved &&
      get().uid === uid &&
      useSettingsStore.getState().approval?.uid === uid &&
      getFirebase().auth.currentUser?.uid === uid,
  })),
);
