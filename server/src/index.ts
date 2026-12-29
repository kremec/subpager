import { dirname, join } from "node:path";

import { loadConfig } from "@/config";
import { openFirestore } from "@/firestore";
import { createIngest } from "@/firestore/events";
import { errorMessage, logError, logInfo } from "@/log";
import { startPushSender } from "@/notifications/push-sender";
import { startReceptionMonitor } from "@/notifications/reception-monitor";
import { startEventJobs } from "@/pager/event-jobs";
import { startOutbox } from "@/pager/outbox";
import { startReceiver } from "@/radio";
import { createSpinSync } from "@/spin/sync";
import { PageType, type Page } from "@/types/pager/page";

async function main() {
  const config = await loadConfig();
  const { receiverId } = config;
  const {
    SPIN_RSS_URL = "https://spin3.sos112.si/javno/ODApi/184",
    SPIN_GROUP_ID = "10015",
    OPENAI_API_KEY,
    SUBPAGER_NO_RADIO,
  } = process.env;
  const db = openFirestore(config);
  logInfo(`Starting Subpager receiver ${receiverId}`);

  const pushes = startPushSender(db);
  const ingest = createIngest(db);
  const outbox = startOutbox(config.outbox, async (page) => {
    const alert = await ingest(page);
    if (alert) pushes.send(alert);
  });
  const spinCache = join(dirname(config.outbox), "spin-candidates.json");
  const spin = SPIN_RSS_URL
    ? createSpinSync(db, SPIN_RSS_URL, spinCache)
    : undefined;
  const jobs = startEventJobs(db, spin?.catalog, OPENAI_API_KEY);
  const stopSpin = spin?.start(Number(SPIN_GROUP_ID), jobs.wake);
  const receiver =
    SUBPAGER_NO_RADIO === "1" ? undefined : startReceiver(config, receive);
  const stopMonitor = startReceptionMonitor(
    db,
    pushes,
    receiverId,
    receiver?.lastAudioAt,
  );
  let stopping = false;

  function receive(call: Page) {
    try {
      const sourceId = db.collection("pagerEvents").doc().id;
      if (call.type !== PageType.TONE) outbox.save(call, sourceId);
      logInfo(`Received call ${sourceId}: ${JSON.stringify(call)}`);
    } catch (error) {
      logError(`Reception storage failed: ${errorMessage(error)}`);
      void stop(1);
    }
  }

  async function stop(exitCode = 0) {
    if (stopping) return;
    stopping = true;
    logInfo("Stopping Subpager");
    // In-flight uploads and health checks can still send alerts.
    const results = await Promise.allSettled([
      outbox.stop(),
      jobs.stop(),
      stopSpin?.(),
      receiver?.stop(),
      stopMonitor(),
    ]);
    for (const result of results)
      if (result.status === "rejected")
        logError(`Shutdown: ${errorMessage(result.reason)}`);
    await pushes.stop();
    await db.terminate();
    process.exit(exitCode);
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => void stop());
}

main().catch((error) => {
  logError(errorMessage(error));
  process.exit(1);
});
