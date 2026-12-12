import { useEffect, useState } from "react";
import { AppState } from "react-native";

import { showErrorToast } from "@/components/ui/toast";
import { migrateDatabase } from "@/db/database-migration";
import { startConnection } from "@/pager/connection-sync";
import { startHistory } from "@/pager/history-sync";
import { useConnectionStore } from "@/stores/connection-store";

export function useAppBootstrap() {
  const [migrated, setMigrated] = useState(false);
  const attempt = useConnectionStore((state) => state.attempt);
  const uid = useConnectionStore((state) => state.uid);
  const approved = useConnectionStore((state) => state.approved);
  const error = useConnectionStore((state) => state.error);
  const retry = useConnectionStore((state) => state.retry);
  const approvedUid = approved ? uid : null;

  useEffect(() => {
    if (migrated) return startConnection();

    let active = true;
    void migrateDatabase()
      .then(() => {
        if (active) setMigrated(true);
      })
      .catch((error: Error) => {
        if (active) useConnectionStore.setState({ error: error.message });
      });

    return () => {
      active = false;
    };
  }, [migrated, attempt]);

  useEffect(() => startHistory(approvedUid), [approvedUid]);

  useEffect(() => {
    if (!error) return;
    if (approved) showErrorToast(error);
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") retry();
    });
    return () => listener.remove();
  }, [approved, error, retry]);

  return { ready: !!uid || error !== null };
}
