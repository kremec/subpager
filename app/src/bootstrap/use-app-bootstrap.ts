import { useEffect } from "react";
import { AppState } from "react-native";

import { showErrorToast } from "@/components/ui/toast";
import { migrateDatabase } from "@/db/database-migration";
import { startConnection } from "@/pager/connection-sync";
import { startHistory } from "@/pager/history-sync";
import { useConnectionStore } from "@/stores/connection-store";

export function useAppBootstrap() {
  const ready = useConnectionStore((state) => state.ready);
  const uid = useConnectionStore((state) => state.uid);
  const approved = useConnectionStore((state) => state.approved);
  const error = useConnectionStore((state) => state.error);
  const retry = useConnectionStore((state) => state.retry);
  const attempt = useConnectionStore((state) => state.attempt);
  const approvedUid = approved ? uid : null;

  useEffect(() => {
    let active = true;
    let stopConnection: (() => void) | undefined;

    void migrateDatabase()
      .then(() => {
        if (active) stopConnection = startConnection();
      })
      .catch((error: Error) => {
        if (active)
          useConnectionStore.setState({ ready: true, error: error.message });
      });

    return () => {
      active = false;
      stopConnection?.();
    };
  }, [attempt]);

  useEffect(() => startHistory(approvedUid), [approvedUid]);

  useEffect(() => {
    if (!error) return;
    showErrorToast(error);
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") retry();
    });
    return () => listener.remove();
  }, [error, retry]);

  return { ready, uid, approved, error, retry };
}
