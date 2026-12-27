import { dirname, join } from "node:path";

import { loadConfig } from "@/config";
import { openFirestore } from "@/firestore";
import { ingest } from "@/firestore/events";
import { errorMessage, logError, logInfo } from "@/log";
import { startPushSender } from "@/notifications/push-sender";
import { startReceptionMonitor } from "@/notifications/reception-monitor";
import { startOutbox } from "@/pager/outbox";
import { startProcessor } from "@/processor";
import { startReceiver } from "@/radio";
import { PageType, type Page } from "@/types/pager/page";

async function main() {
  const config = await loadConfig();
  const { receiverId } = config;
  const db = await openFirestore(config.firebase);
  logInfo(`Starting Subpager receiver ${receiverId}`);

  const pushes = startPushSender(db);
  const outbox = startOutbox(config.outbox, async (page) => {
    const alert = await ingest(db, page);
    if (alert) pushes.send(alert);
  });
  const stopProcessor = startProcessor(
    db,
    join(dirname(config.outbox), "spin-candidates.json"),
  );
  const noRadio = process.env.SUBPAGER_NO_RADIO === "1";
  const receiver = noRadio ? undefined : startReceiver(config, receive);
  const stopMonitor = startReceptionMonitor(
    db,
    pushes,
    receiverId,
    receiver?.lastAudioAt,
  );
  let stopping = false;

  function receive(call: Page) {
    if (stopping) return;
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
      ...stopProcessor(),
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
