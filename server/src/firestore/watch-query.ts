import type { Query, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { createErrorReporter } from "@/log";

// Firestore retries transient disconnects. A terminal listener error needs a new subscription.
export function watchQuery(
  name: string,
  query: Query,
  update: (docs: QueryDocumentSnapshot[] | undefined) => void,
) {
  let retry: ReturnType<typeof setTimeout>;
  let unsubscribe: () => void;
  const report = createErrorReporter(name + " listener");
  function listen() {
    unsubscribe = query.onSnapshot(
      ({ docs }) => {
        report(null);
        update(docs);
      },
      (error) => {
        report(`Disconnected; reconnecting in 30 seconds: ${error.message}`);
        update(undefined);
        retry = setTimeout(listen, 30_000);
      },
    );
  }
  listen();
  return () => {
    clearTimeout(retry);
    unsubscribe();
  };
}
