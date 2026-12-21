import { useEffect } from "react";
import { AppState } from "react-native";

import { migrateDatabase } from "@/db/database-migration";
import { startConnection } from "@/pager/connection-sync";
import { useConnectionStore } from "@/stores/connection-store";

export function useAppBootstrap() {
  const ready = useConnectionStore(
    (state) => state.approved || (!!state.uid && !state.failed),
  );
  const attempt = useConnectionStore((state) => state.attempt);

  useEffect(() => {
    let active = true;
    let disconnect: (() => void) | undefined;

    void migrateDatabase()
      .then(() => {
        if (active) disconnect = startConnection();
      })
      .catch((error: Error) => {
        if (active) useConnectionStore.getState().fail(error.message);
      });

    const listener = AppState.addEventListener("change", (state) => {
      const { failed, retry } = useConnectionStore.getState();
      if (state === "active" && failed) retry();
    });
    return () => {
      active = false;
      listener.remove();
      disconnect?.();
    };
  }, [attempt]);

  return { ready };
}
