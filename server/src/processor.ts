import type { QueuedEvent, EventJob } from "@/types/pager/event-job";
import type { Firestore } from "firebase-admin/firestore";
import { EventJobs } from "@/pager/event-jobs";
import { schedule } from "@/schedule";
import { SpinSync } from "@/spin/sync";
import { watchSpin } from "@/spin/live";
import { watchQuery } from "@/firestore/watch-query";

export function startProcessor(db: Firestore, cachePath: string) {
  const {
    SPIN_RSS_URL = "https://spin3.sos112.si/javno/ODApi/184",
    SPIN_GROUP_ID = "10015",
    OPENAI_API_KEY,
  } = process.env;
  const spin = SPIN_RSS_URL
    ? new SpinSync(db, SPIN_RSS_URL, () => events.wake(), cachePath)
    : undefined;
  const group = Number(SPIN_GROUP_ID);
  if (
    spin &&
    SPIN_GROUP_ID !== "0" &&
    (!Number.isSafeInteger(group) || group <= 0)
  )
    throw new Error("Invalid public SPIN group ID");
  const worker = new EventJobs(db, spin, OPENAI_API_KEY);
  let jobs: QueuedEvent[] | undefined;
  const events = schedule(
    () => jobs && worker.next(jobs),
    ({ id }) => worker.run(id),
  );
  const query = db.collection("eventJobs").where("active", "==", true);
  const unsubscribe = watchQuery("eventJobs", query, (docs) => {
    jobs = docs?.map((doc) => ({ ...(doc.data() as EventJob), id: doc.id }));
    events.wake();
  });
  spin?.start();
  const disconnect =
    spin && SPIN_GROUP_ID !== "0" ? watchSpin(group, spin) : undefined;
  return async () => {
    disconnect?.();
    unsubscribe();
    await Promise.all([events.stop(), spin?.stop()]);
  };
}
