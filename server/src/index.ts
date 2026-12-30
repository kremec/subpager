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

function readSpinSettings() {
  const { SPIN_GROUP_ID: id, SPIN_RSS_URL: url } = process.env;
  const group = Number(id);
  if (!id || !/^\d+$/.test(id) || !Number.isSafeInteger(group))
    throw new Error("Missing or invalid SPIN_GROUP_ID");
  if (group === 0 && url === "") return { url, group };
  if (!url || !/^https?:\/\/[^/\\\s]\S*$/i.test(url) || !URL.canParse(url))
    throw new Error("Missing or invalid SPIN_RSS_URL");
  return { url, group };
}

function readToken(name: string) {
  const token = process.env[name];
  if (token === undefined || /\s/.test(token))
    throw new Error(`Missing or invalid ${name}`);
  return token;
}

async function main() {
  const args = new Set(Bun.argv.slice(2));
  const syncOnly = args.delete("--sync-only");
  const checkConfig = args.delete("--check-config");
  if (args.size) throw new Error(`Unknown argument: ${[...args].join(" ")}`);

  const { url, group } = readSpinSettings();
  const openAiKey = readToken("OPENAI_API_KEY");
  const expoToken = readToken("EXPO_ACCESS_TOKEN");
  const radio = syncOnly ? undefined : readRadioSettings();
  const db = openFirestore();
  if (checkConfig) return db.terminate();
  logInfo(
    radio
      ? `Starting Subpager receiver ${radio.receiverId}`
      : "Starting Subpager sync",
  );

  const pushes = startPushSender(db, expoToken);
  const outbox = startOutbox(async (page) => {
    const alert = await ingest(db, page);
    if (alert) pushes.send(alert);
  });
  const spin = url ? createSpinSync(db, url) : undefined;
  const jobs = startEventJobs(db, openAiKey, spin?.catalog);
  const stopSpin = spin?.start(group, jobs.wake);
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
