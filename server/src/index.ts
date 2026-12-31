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
  const {
    SPIN_GROUP_ID: legacy,
    SPIN_GROUP_IDS: ids,
    SPIN_RSS_URL: url,
  } = process.env;
  // Upgrade the two deployed regional configurations together. An explicit
  // list always wins, including for receivers that only poll (0).
  const feeds = "https://spin3.sos112.si/javno/ODApi/";
  if (
    ids === undefined &&
    ((legacy === "10015" && url === feeds + "184") ||
      (legacy === "10020" && url === feeds + "150"))
  )
    return { groups: [10015, 10020, 10013, 10014, 10018], url: feeds + "true" };

  const raw = ids ?? legacy;
  const groups = raw === "0" ? [] : [...new Set(raw?.split(",").map(Number))];
  if (
    !raw ||
    !/^\d+(,\d+)*$/.test(raw) ||
    groups.some((id) => !Number.isSafeInteger(id) || id === 0)
  )
    throw new Error("Missing or invalid SPIN_GROUP_IDS");
  if (!groups.length && url === "") return { url, groups };
  if (!url || !/^https?:\/\/[^/\\\s]\S*$/i.test(url) || !URL.canParse(url))
    throw new Error("Missing or invalid SPIN_RSS_URL");
  return { url, groups };
}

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

  const { url, groups } = readSpinSettings();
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
  const spin = url ? createSpinSync(db, url) : undefined;
  const jobs = startEventJobs(db, openAiKey, spin?.catalog);
  const stopSpin = spin?.start(groups, jobs.wake);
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
