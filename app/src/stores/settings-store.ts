import "expo-sqlite/localStorage/install";
import { create } from "zustand";
import { combine, createJSONStorage, persist } from "zustand/middleware";

import { clearHistory } from "@/db/repositories/pager-repository";
import { settingsSchema, type Settings } from "@/types/settings";

export const useSettingsStore = create(
  persist(
    combine(settingsSchema.parse({}), (set, get) => ({
      saveApproval: (approval: Settings["approval"]) => {
        if (!approval || get().approval?.uid !== approval.uid) {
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
