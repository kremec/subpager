import type { Firestore } from "firebase-admin/firestore";
import { PushDelivery } from "./notifications/delivery";
import { EventJobs } from "./event-jobs";
import { createErrorReporter } from "./log";
import type { FirestoreUsers } from "./users";
import { SpinSync } from "./spin/sync";
import { watchSpin } from "./spin/live";
import { watchQuery } from "./watch-query";

// One listener and one due timer per queue. No periodic Firestore reads.
function startQueue<T>(
  db: Firestore,
  name: "pushJobs" | "eventJobs",
  worker: {
    run(id: string): Promise<void>;
    next(jobs: (T & { id: string })[]): { id: string; at: number } | undefined;
  },
) {
  const report = createErrorReporter(name);
  let jobs: (T & { id: string })[] | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let running: Promise<void> | undefined;
  let retry: { id: string; at: number } | undefined;

  const query = db.collection(name).where("active", "==", true);
  const unsubscribe = watchQuery(name, query, (docs) => {
    jobs = docs?.map((doc) => ({ ...(doc.data() as T), id: doc.id }));
    schedule();
  });

  function schedule() {
    clearTimeout(timer);
    if (!jobs || running) return;
    const next = retry ?? worker.next(jobs);
    if (!next) return;
    const delay = Math.max(0, next.at - Date.now());
    timer = setTimeout(
      () => {
        running = run(next.id);
      },
      Math.min(2_147_483_647, delay),
    );
  }

  async function run(id: string) {
    try {
      await worker.run(id);
      retry = undefined;
      report(null);
    } catch (error) {
      retry = { id, at: Date.now() + 15_000 };
      report(error instanceof Error ? error.message : String(error));
    } finally {
      running = undefined;
      schedule();
    }
  }

  function stop() {
    unsubscribe();
    jobs = undefined;
    clearTimeout(timer);
    return running;
  }
  return { schedule, stop };
}

export function startProcessor(
  db: Firestore,
  users: FirestoreUsers,
  cachePath: string,
) {
  const {
    SPIN_RSS_URL = "https://spin3.sos112.si/javno/ODApi/184",
    SPIN_GROUP_ID = "10015",
    EXPO_ACCESS_TOKEN,
    OPENAI_API_KEY,
  } = process.env;
  const spin = SPIN_RSS_URL
    ? new SpinSync(db, SPIN_RSS_URL, () => events.schedule(), cachePath)
    : undefined;
  const group = Number(SPIN_GROUP_ID);
  if (
    spin &&
    SPIN_GROUP_ID !== "0" &&
    (!Number.isSafeInteger(group) || group <= 0)
  )
    throw new Error("Invalid public SPIN group ID");
  users.start();
  const pushes = startQueue(
    db,
    "pushJobs",
    new PushDelivery(db, users, EXPO_ACCESS_TOKEN),
  );
  const events = startQueue(
    db,
    "eventJobs",
    new EventJobs(db, spin, OPENAI_API_KEY),
  );
  spin?.start();
  const disconnect =
    spin && SPIN_GROUP_ID !== "0" ? watchSpin(group, spin) : undefined;
  return async () => {
    disconnect?.();
    users.stop();
    await Promise.all([pushes.stop(), events.stop(), spin?.stop()]);
  };
}
