import { showErrorToast } from "@/components/ui/toast";
import { saveEventPreference } from "@/pager/firebase";
import { useConnectionStore } from "@/stores/connection-store";
import { t } from "@/translation/use-translation";
import type { EventPreference } from "@/types/settings";

export function useEventPreferences() {
  const uid = useConnectionStore((state) => state.uid);
  const preferences = useConnectionStore((state) => state.preferences);
  const disabled = useConnectionStore((state) => !state.registration);

  async function savePreference(preference: EventPreference, enabled: boolean) {
    if (!uid || disabled) return;
    try {
      await saveEventPreference(uid, preference, enabled);
    } catch (error) {
      showErrorToast(
        error instanceof Error
          ? t("eventSettingsSaveError", { error: error.message })
          : t("eventSettingsSaveFailed"),
      );
    }
  }

  return { preferences, disabled, savePreference };
}
