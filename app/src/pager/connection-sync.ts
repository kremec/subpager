import { onAuthStateChanged, signInAnonymously } from "firebase/auth";
import { doc, onSnapshot, type DocumentSnapshot } from "firebase/firestore";

import { showErrorToast } from "@/components/ui/toast";
import { clearNotifications } from "@/notifications/notification-lifecycle";
import { getFirebase } from "@/pager/firebase";
import { useConnectionStore } from "@/stores/connection-store";
import { useSettingsStore } from "@/stores/settings-store";
import { t } from "@/translation/use-translation";
import { registrationSchema } from "@/types/connection";
import { preferencesSchema } from "@/types/settings";

function syncDevice(snapshot: DocumentSnapshot) {
  const uid = snapshot.id;
  const data = snapshot.data();
  const preferences = preferencesSchema.parse(data ?? {});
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
      useConnectionStore.setState({
        approved: false,
        registration: undefined,
        error: t("settingsSaveFailed"),
      });
      return;
    }
    showErrorToast(t("historyClearFailed"));
  }
  useConnectionStore.setState({
    approved,
    preferences,
    registration: approved ? registrationSchema.parse(data) : undefined,
    error: null,
  });
  if (!approved) clearNotifications();
}

function watchDevice(uid: string | null) {
  const { approval } = useSettingsStore.getState();
  const saved = approval?.uid === uid ? approval.preferences : null;
  useConnectionStore.setState({
    uid,
    approved: !!saved,
    preferences: saved ?? preferencesSchema.parse({}),
    registration: undefined,
    error: uid ? null : t("deviceUnavailable"),
  });
  if (!uid) return;

  const { database, auth } = getFirebase();
  return onSnapshot(
    doc(database, "users", uid),
    { includeMetadataChanges: true },
    (snapshot) => {
      if (auth.currentUser?.uid === uid) syncDevice(snapshot);
    },
    (error) => {
      if (auth.currentUser?.uid === uid)
        useConnectionStore.setState({ error: error.message });
    },
  );
}

export function startConnection() {
  let active = true;
  let stopAuth: (() => void) | undefined;
  let stopDevice: (() => void) | undefined;

  async function connect() {
    const { auth } = getFirebase();
    await auth.authStateReady();
    if (!active) return;
    if (!auth.currentUser) await signInAnonymously(auth);
    if (!active) return;
    stopAuth = onAuthStateChanged(auth, (user) => {
      if (!active) return;
      stopDevice?.();
      stopDevice = watchDevice(user?.uid ?? null);
    });
  }

  void connect().catch((error) => {
    if (active)
      useConnectionStore.setState({
        error: error instanceof Error ? error.message : t("connectionFailed"),
      });
  });
  return () => {
    active = false;
    stopAuth?.();
    stopDevice?.();
  };
}
