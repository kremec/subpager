import { showErrorToast } from "@/components/ui/toast";
import {
  type MessagePreference,
  saveMessagePreference,
} from "@/pager/firebase";
import { useConnectionStore } from "@/stores/connection-store";
import { t } from "@/translation/use-translation";

export function useMessagePreferences() {
  const uid = useConnectionStore((state) => state.uid);
  const preferences = useConnectionStore((state) => state.preferences);
  const disabled = useConnectionStore((state) => !state.registration);

  async function savePreference(
    preference: MessagePreference,
    enabled: boolean,
  ) {
    if (!uid || disabled) return;
    try {
      await saveMessagePreference(uid, preference, enabled);
    } catch (error) {
      showErrorToast(
        error instanceof Error
          ? t("messageSettingsSaveError", { error: error.message })
          : t("messageSettingsSaveFailed"),
      );
    }
  }

  return { preferences, disabled, savePreference };
}
