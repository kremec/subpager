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
  const args = new Set(Bun.argv.slice(2));
  const syncOnly = args.delete("--sync-only");
  const checkConfig = args.delete("--check-config");
  if (args.size) throw new Error(`Unknown argument: ${[...args].join(" ")}`);

  const { SPIN_RSS_URL, SPIN_GROUP_ID, OPENAI_API_KEY, EXPO_ACCESS_TOKEN } =
    process.env;
  const spinGroup = Number(SPIN_GROUP_ID);
  if (
    !SPIN_GROUP_ID ||
    !/^\d+$/.test(SPIN_GROUP_ID) ||
    !Number.isSafeInteger(spinGroup)
  )
    throw new Error("Missing or invalid SPIN_GROUP_ID");
  if (SPIN_RSS_URL === "") {
    if (spinGroup !== 0)
      throw new Error("A live SPIN group requires SPIN_RSS_URL");
  } else if (
    !SPIN_RSS_URL ||
    !/^https?:\/\//i.test(SPIN_RSS_URL) ||
    !URL.canParse(SPIN_RSS_URL)
  )
    throw new Error("Missing or invalid SPIN_RSS_URL");
  if (OPENAI_API_KEY === undefined) throw new Error("Missing OPENAI_API_KEY");
  if (EXPO_ACCESS_TOKEN === undefined)
    throw new Error("Missing EXPO_ACCESS_TOKEN");

  const radio = syncOnly ? undefined : readRadioSettings();
  const db = openFirestore();
  if (checkConfig) {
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
  const jobs = startEventJobs(db, OPENAI_API_KEY, spin?.catalog);
  const stopSpin = spin?.start(spinGroup, jobs.wake);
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
