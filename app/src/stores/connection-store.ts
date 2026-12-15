import { create } from "zustand";
import { combine } from "zustand/middleware";

import { showErrorToast } from "@/components/ui/toast";
import { getFirebase } from "@/pager/firebase";
import { useSettingsStore } from "@/stores/settings-store";
import { connectionSchema } from "@/types/connection";

export const useConnectionStore = create(
  combine(connectionSchema.parse({}), (set, get) => ({
    fail: (error: string) => {
      if (get().approved) showErrorToast(error);
      set({ error });
    },
    retry: () => set({ error: null, attempt: get().attempt + 1 }),
    hasAccess: (uid: string) =>
      get().approved &&
      get().uid === uid &&
      useSettingsStore.getState().approval?.uid === uid &&
      getFirebase().auth.currentUser?.uid === uid,
  })),
);
