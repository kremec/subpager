import "expo-sqlite/localStorage/install";
import { create } from "zustand";
import { combine, createJSONStorage, persist } from "zustand/middleware";

import { clearHistory } from "@/db/repositories/pager-repository";
import type { MessagePreferences } from "@/pager/types";

interface Approval {
  uid: string;
  preferences: MessagePreferences;
}

export const useSettingsStore = create(
  persist(
    combine({ approval: null as Approval | null }, (set, get) => ({
      saveApproval: (approval: Approval | null) => {
        if (get().approval?.uid !== approval?.uid) {
          // Revoke offline access before clearing the previous owner's history.
          set({ approval: null });
          clearHistory();
        }
        if (approval) set({ approval });
      },
    })),
    {
      name: "subpager.settings",
      storage: createJSONStorage(() => localStorage),
      version: 1,
    },
  ),
);
