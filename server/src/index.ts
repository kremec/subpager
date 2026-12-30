import { openFirestore } from "@/firestore";
import { ingest } from "@/firestore/events";
import { errorMessage, logError, logInfo } from "@/log";
import { startPushSender } from "@/notifications/push-sender";
import { startReceptionMonitor } from "@/notifications/reception-monitor";
import { startEventJobs } from "@/pager/event-jobs";
import { startOutbox } from "@/pager/outbox";
import { checkRadioTools, startReceiver } from "@/radio";
import { createSpinSync } from "@/spin/sync";
import { PageType, type Page } from "@/types/pager/page";

async function main() {
  const {
    SPIN_RSS_URL = "https://spin3.sos112.si/javno/ODApi/184",
    SPIN_GROUP_ID = "10015",
    OPENAI_API_KEY,
    SUBPAGER_NO_RADIO,
  } = process.env;
  const syncOnly = SUBPAGER_NO_RADIO === "1";
  const receiverId = process.env.RECEIVER_ID ?? (syncOnly ? "sync" : undefined);
  if (!receiverId || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(receiverId))
    throw new Error("Missing or invalid RECEIVER_ID");

  const db = openFirestore();
  if (process.argv[2] === "--check-config") {
    if (!syncOnly) checkRadioTools();
    await db.terminate();
    return;
  }
  logInfo(`Starting Subpager receiver ${receiverId}`);

  const pushes = startPushSender(db);
  const outbox = startOutbox("data/outbox", async (page) => {
    const alert = await ingest(db, page);
    if (alert) pushes.send(alert);
  });
  const spin = SPIN_RSS_URL
    ? createSpinSync(db, SPIN_RSS_URL, "data/spin-candidates.json")
    : undefined;
  const jobs = startEventJobs(db, spin?.catalog, OPENAI_API_KEY);
  const stopSpin = spin?.start(Number(SPIN_GROUP_ID), jobs.wake);
  const receiver = syncOnly ? undefined : startReceiver(receive);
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
