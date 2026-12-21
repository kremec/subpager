import { useEffect, useState } from "react";
import { AppState } from "react-native";

import { migrateDatabase } from "@/db/database-migration";
import { startConnection } from "@/pager/connection-sync";
import { useConnectionStore } from "@/stores/connection-store";
import { checkForUpdate, type Release } from "@/updates";

export function useAppBootstrap() {
  const [release, setRelease] = useState<Release>();
  const ready = useConnectionStore(
    (state) => state.approved || (!!state.uid && !state.failed),
  );
  const attempt = useConnectionStore((state) => state.attempt);

  useEffect(() => {
    void checkForUpdate()
      .then(setRelease)
      .catch(() => {});
  }, []);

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

  return { ready, release, dismissUpdate: () => setRelease(undefined) };
}
