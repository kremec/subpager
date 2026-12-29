import { onAuthStateChanged, signInAnonymously } from "firebase/auth";
import { onSnapshot, type DocumentSnapshot } from "firebase/firestore";
import { shallow } from "zustand/shallow";

import { showErrorToast } from "@/components/ui/toast";
import {
  clearNotifications,
  startNotificationLifecycle,
} from "@/notifications/notification-lifecycle";
import { deviceDocument, getFirebase } from "@/pager/firebase";
import { startHistory } from "@/pager/history-sync";
import { useConnectionStore } from "@/stores/connection-store";
import { useSettingsStore } from "@/stores/settings-store";
import { t } from "@/translation/use-translation";
import { registrationSchema } from "@/types/connection";
import { preferencesSchema } from "@/types/settings";

const preferenceKeys = preferencesSchema.keyof().options;

function syncDevice(snapshot: DocumentSnapshot) {
  const uid = snapshot.id;
  const data = snapshot.data();
  const previous = useConnectionStore.getState().preferences;
  const parsed = preferencesSchema.parse(data ?? {});
  const unchanged = preferenceKeys.every((key) =>
    shallow(previous[key], parsed[key]),
  );
  const preferences = unchanged ? previous : parsed;

  // Local writes can update filters, but only the server can grant access.
  if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
    if (data) useConnectionStore.setState({ preferences });
    return;
  }

  const approved = data?.approved === true;
  try {
    useSettingsStore
      .getState()
      .saveApproval(approved ? { uid, preferences } : null);
  } catch {
    if (approved) {
      useConnectionStore.setState({ approved: false, registration: undefined });
      useConnectionStore.getState().fail(t("settingsSaveFailed"));
      return;
    }
    showErrorToast(t("historyClearFailed"));
  }
  useConnectionStore.setState({
    approved,
    preferences,
    registration: approved ? registrationSchema.parse(data) : undefined,
    failed: false,
  });
  if (!approved) clearNotifications();
}

function watchDevice(uid: string) {
  const { auth } = getFirebase();
  const { approval } = useSettingsStore.getState();
  const saved = approval?.uid === uid ? approval.preferences : null;
  useConnectionStore.setState({
    uid,
    approved: !!saved,
    preferences: saved ?? preferencesSchema.parse({}),
    registration: undefined,
    failed: false,
  });

  let stopHistory = saved ? startHistory(uid) : undefined;
  let stopNotifications: (() => void) | undefined;
  const stop = () => {
    stopHistory?.();
    stopNotifications?.();
    stopHistory = undefined;
    stopNotifications = undefined;
  };
  const unsubscribe = onSnapshot(
    deviceDocument(uid),
    { includeMetadataChanges: true },
    (snapshot) => {
      if (auth.currentUser?.uid !== uid) return;
      syncDevice(snapshot);
      const { approved, registration } = useConnectionStore.getState();
      if (!approved) return stop();
      stopHistory ??= startHistory(uid);
      if (registration) stopNotifications ??= startNotificationLifecycle(uid);
    },
    (error) => useConnectionStore.getState().fail(error.message),
  );
  return () => {
    unsubscribe();
    stop();
  };
}

export function startConnection() {
  const { auth } = getFirebase();
  const { fail } = useConnectionStore.getState();
  let active = true;
  let stopDevice: (() => void) | undefined;

  const stopAuth = onAuthStateChanged(auth, (user) => {
    if (!active) return;
    stopDevice?.();
    if (user) {
      stopDevice = watchDevice(user.uid);
      return;
    }

    useConnectionStore.setState({
      uid: null,
      approved: false,
      registration: undefined,
    });
    // Only create an identity on first sign-in, never replace a lost approval.
    if (stopDevice) {
      stopDevice = undefined;
      fail(t("deviceUnavailable"));
      return;
    }
    void signInAnonymously(auth).catch((error) => {
      if (active)
        fail(error instanceof Error ? error.message : t("connectionFailed"));
    });
  });
  return () => {
    active = false;
    stopAuth();
    stopDevice?.();
  };
}
