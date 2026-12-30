import { openFirestore } from "@/firestore";
import { ingest } from "@/firestore/events";
import { errorMessage, logError, logInfo } from "@/log";
import { startPushSender } from "@/notifications/push-sender";
import { startReceptionMonitor } from "@/notifications/reception-monitor";
import { startEventJobs } from "@/pager/event-jobs";
import { startOutbox } from "@/pager/outbox";
import { readRadioSettings, startReceiver } from "@/radio";
import { createSpinSync } from "@/spin/sync";
import { PageType, type Page } from "@/types/pager/page";

async function main() {
  const { SPIN_RSS_URL, SPIN_GROUP_ID, OPENAI_API_KEY, EXPO_ACCESS_TOKEN } =
    process.env;
  if (
    SPIN_RSS_URL === undefined ||
    (SPIN_RSS_URL !== "" && !URL.canParse(SPIN_RSS_URL))
  )
    throw new Error("Missing or invalid SPIN_RSS_URL");
  if (
    !SPIN_GROUP_ID ||
    !/^\d+$/.test(SPIN_GROUP_ID) ||
    !Number.isSafeInteger(Number(SPIN_GROUP_ID))
  )
    throw new Error("Missing or invalid SPIN_GROUP_ID");
  if (OPENAI_API_KEY === undefined) throw new Error("Missing OPENAI_API_KEY");
  if (EXPO_ACCESS_TOKEN === undefined)
    throw new Error("Missing EXPO_ACCESS_TOKEN");

  const radio = process.argv.includes("--sync-only")
    ? undefined
    : readRadioSettings();
  const db = openFirestore();
  if (process.argv.includes("--check-config")) {
    await db.terminate();
    return;
  }
  logInfo(
    radio
      ? `Starting Subpager receiver ${radio.receiverId}`
      : "Starting Subpager sync",
  );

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
  const receiver = radio && startReceiver(radio, receive);
  const stopMonitor = startReceptionMonitor(db, pushes, receiver);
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
