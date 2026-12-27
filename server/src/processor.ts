import type { Firestore } from "firebase-admin/firestore";

import { startEventJobs } from "@/pager/event-jobs";
import { createSpinSync } from "@/spin/sync";

export function startProcessor(db: Firestore, cachePath: string) {
  const {
    SPIN_RSS_URL = "https://spin3.sos112.si/javno/ODApi/184",
    SPIN_GROUP_ID = "10015",
    OPENAI_API_KEY,
  } = process.env;
  const spin = SPIN_RSS_URL
    ? createSpinSync(db, SPIN_RSS_URL, cachePath)
    : undefined;
  const jobs = startEventJobs(db, spin?.catalog, OPENAI_API_KEY);
  const stopSpin = spin?.start(Number(SPIN_GROUP_ID), jobs.wake);

  return () => [jobs.stop(), stopSpin?.()];
}
