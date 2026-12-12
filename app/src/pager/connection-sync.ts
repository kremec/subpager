import * as Notifications from "expo-notifications";

import { onAuthStateChanged, signInAnonymously } from "firebase/auth";
import { doc, onSnapshot } from "firebase/firestore";

import { showErrorToast } from "@/components/ui/toast";
import {
  cacheApproval,
  cachedApproval,
} from "@/db/repositories/pager-repository";
import { getFirebase } from "@/pager/firebase";
import {
  defaultPreferences,
  useConnectionStore,
} from "@/stores/connection-store";
import { t } from "@/translation/use-translation";

export function startConnection() {
  let cancelled = false;
  let unsubscribeAuth: (() => void) | undefined;
  let unsubscribeMember: (() => void) | undefined;
  const set = useConnectionStore.setState;
  async function connect() {
    try {
      const { auth, database } = getFirebase();
      await auth.authStateReady();
      if (cancelled) return;
      if (!auth.currentUser) await signInAnonymously(auth);
      if (cancelled) return;
      unsubscribeAuth = onAuthStateChanged(auth, (user) => {
        if (cancelled) return;
        unsubscribeMember?.();
        const nextUid = user?.uid ?? null;
        let saved;
        try {
          if (nextUid) saved = cachedApproval(nextUid);
        } catch {
          showErrorToast(t("approvalReadFailed"));
        }
        set({
          uid: nextUid,
          approved: !!saved,
          preferences: saved ?? defaultPreferences,
          ready: true,
          registration: undefined,
          error: nextUid ? null : t("deviceUnavailable"),
        });
        if (!nextUid) return;
        const matchingIdentity = () =>
          !cancelled &&
          useConnectionStore.getState().uid === nextUid &&
          auth.currentUser?.uid === nextUid;
        unsubscribeMember = onSnapshot(
          doc(database, "users", nextUid),
          { includeMetadataChanges: true },
          (snapshot) => {
            if (!matchingIdentity()) return;
            const data = snapshot.data();
            const preferences = {
              showTestMessages: data?.showTestMessages !== false,
              showVajaMessages: data?.showVajaMessages !== false,
              disabledRegions: data?.disabledRegions ?? [],
            };
            // Local preferences are optimistic. Only the server can grant access.
            if (
              snapshot.metadata.fromCache ||
              snapshot.metadata.hasPendingWrites
            ) {
              if (data) set({ preferences });
              return;
            }
            const approvedByServer = data?.approved === true;
            const token = data?.expoPushToken;
            set({
              approved: approvedByServer,
              preferences,
              registration: {
                expoPushToken: typeof token === "string" ? token : null,
                androidPagerRows: data?.androidPagerRows === true,
                iosPagerAlerts: data?.iosPagerAlerts ?? null,
              },
              error: null,
            });
            try {
              const reset = cacheApproval(
                nextUid,
                approvedByServer ? preferences : null,
              );
              if (reset)
                void reset.catch(() => showErrorToast(t("settingsSaveFailed")));
            } catch {
              showErrorToast(
                approvedByServer
                  ? t("settingsSaveFailed")
                  : t("historyClearFailed"),
              );
            }
            if (!approvedByServer) {
              void Notifications.dismissAllNotificationsAsync().catch(() =>
                showErrorToast(t("notificationsClearFailed")),
              );
              void Notifications.clearLastNotificationResponseAsync().catch(
                () => showErrorToast(t("notificationsClearFailed")),
              );
            }
          },
          (failure) => {
            if (matchingIdentity()) set({ error: failure.message });
          },
        );
      });
    } catch (failure) {
      if (cancelled) return;
      set({
        error:
          failure instanceof Error ? failure.message : t("connectionFailed"),
        ready: true,
      });
    }
  }
  void connect();
  return () => {
    cancelled = true;
    unsubscribeAuth?.();
    unsubscribeMember?.();
  };
}
