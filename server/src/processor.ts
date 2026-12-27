import type { Firestore } from "firebase-admin/firestore";

import { EventJobs } from "@/pager/event-jobs";
import { watchSpin } from "@/spin/live";
import { SpinSync } from "@/spin/sync";

export function startProcessor(db: Firestore, cachePath: string) {
  const {
    SPIN_RSS_URL = "https://spin3.sos112.si/javno/ODApi/184",
    SPIN_GROUP_ID = "10015",
    OPENAI_API_KEY,
  } = process.env;
  const spin = SPIN_RSS_URL
    ? new SpinSync(db, SPIN_RSS_URL, cachePath)
    : undefined;
  const live = spin && SPIN_GROUP_ID !== "0";
  const group = Number(SPIN_GROUP_ID);
  if (live && (!Number.isSafeInteger(group) || group <= 0))
    throw new Error("Invalid public SPIN group ID");
  const jobs = new EventJobs(db, spin, OPENAI_API_KEY);

  jobs.start();
  spin?.start(() => jobs.wake());
  const disconnect = live ? watchSpin(group, spin) : undefined;

  return async () => {
    disconnect?.();
    await Promise.all([jobs.stop(), spin?.stop()]);
  };
}
