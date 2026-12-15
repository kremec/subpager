import { create } from "zustand";
import { combine } from "zustand/middleware";

import { showErrorToast } from "@/components/ui/toast";
import { getFirebase, saveEventPreference } from "@/pager/firebase";
import { useSettingsStore } from "@/stores/settings-store";
import { t } from "@/translation/use-translation";
import { connectionSchema } from "@/types/connection";
import type { EventPreference } from "@/types/settings";

export const useConnectionStore = create(
  combine(connectionSchema.parse({}), (set, get) => ({
    fail: (error: string) => {
      set({ failed: true });
      showErrorToast(error);
    },
    retry: () => set({ failed: false, attempt: get().attempt + 1 }),
    savePreference: async (preference: EventPreference, enabled: boolean) => {
      const { uid, registration } = get();
      if (!uid || !registration) return;
      try {
        await saveEventPreference(uid, preference, enabled);
      } catch (error) {
        showErrorToast(
          error instanceof Error
            ? t("eventSettingsSaveError", { error: error.message })
            : t("eventSettingsSaveFailed"),
        );
      }
    },
    hasAccess: (uid: string) =>
      get().approved &&
      get().uid === uid &&
      useSettingsStore.getState().approval?.uid === uid &&
      getFirebase().auth.currentUser?.uid === uid,
  })),
);
