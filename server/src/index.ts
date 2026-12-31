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

function readToken(name: string) {
  const token = process.env[name];
  if (token === undefined || /\s/.test(token))
    throw new Error(`Missing or invalid ${name}`);
  return token;
}

async function main() {
  const [arg, ...extra] = Bun.argv.slice(2);
  if (extra.length || (arg !== undefined && arg !== "--check-config"))
    throw new Error("Usage: bun src/index.ts [--check-config]");

  const spinEnabled = process.env.SPIN_ENABLED;
  if (spinEnabled !== "true" && spinEnabled !== "false")
    throw new Error("Missing or invalid SPIN_ENABLED");
  const openAiKey = readToken("OPENAI_API_KEY");
  const expoToken = readToken("EXPO_ACCESS_TOKEN");
  const radio = readRadioSettings();
  const db = openFirestore();
  if (arg === "--check-config") return db.terminate();
  logInfo(`Starting Subpager receiver ${radio.receiverId}`);

  const pushes = startPushSender(db, expoToken);
  const outbox = startOutbox(async (page) => {
    const alert = await ingest(db, page);
    if (alert) pushes.send(alert);
  });
  const spin = spinEnabled === "true" ? createSpinSync(db) : undefined;
  const jobs = startEventJobs(db, openAiKey, spin?.catalog);
  const stopSpin = spin?.start(jobs.wake);
  const receiver = startReceiver(radio, receive);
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
      receiver.stop(),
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
