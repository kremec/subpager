import type { Query, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { createErrorReporter } from "./log";

// Firestore retries transient disconnects. A terminal listener error needs a new subscription.
export function watchQuery(
  name: string,
  query: Query,
  update: (docs: QueryDocumentSnapshot[] | undefined) => void,
) {
  let retry: ReturnType<typeof setTimeout>;
  const report = createErrorReporter(name + " listener");
  let stopped = false;
  function listen() {
    return query.onSnapshot(
      ({ docs }) => {
        if (stopped) return;
        report(null);
        update(docs);
      },
      (error) => {
        if (stopped) return;
        report(`Disconnected; reconnecting in 30 seconds: ${error.message}`);
        update(undefined);
        retry = setTimeout(() => {
          unsubscribe = listen();
        }, 30_000);
      },
    );
  }
  let unsubscribe = listen();
  return () => {
    stopped = true;
    clearTimeout(retry);
    unsubscribe();
  };
}
