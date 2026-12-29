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
          try {
            set({ approval: null });
          } catch {
            // A failed write leaves the previous approval on disk.
            useSettingsStore.persist.clearStorage();
          } finally {
            clearHistory();
          }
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
