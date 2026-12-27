import { dirname, join } from "node:path";

import { loadConfig } from "@/config";
import { openFirestore } from "@/firestore";
import { ingest } from "@/firestore/events";
import { errorMessage, logError, logInfo } from "@/log";
import { PushSender } from "@/notifications/push-sender";
import { startReceptionMonitor } from "@/notifications/reception-monitor";
import { Outbox } from "@/pager/outbox";
import { startProcessor } from "@/processor";
import { RadioReceiver } from "@/radio";
import { recoverUsb } from "@/radio/recover-usb";
import { PageType, type Page } from "@/types/pager/page";

async function main() {
  const config = await loadConfig();
  const { receiverId } = config;
  const noRadio = process.env.SUBPAGER_NO_RADIO === "1";
  const recover = process.env.SUBPAGER_USB_RECOVERY === "1";
  const db = await openFirestore(config.firebase);
  const pushes = new PushSender(db);

  const outbox = new Outbox(config.outbox, async (page) => {
    const alert = await ingest(db, page);
    if (alert) pushes.send(alert);
  });
  const stopProcessor = startProcessor(
    db,
    join(dirname(config.outbox), "spin-candidates.json"),
  );
  pushes.start();

  const receiver = noRadio
    ? undefined
    : new RadioReceiver({
        radio: config.radio,
        recoverUsb: recover ? recoverUsb : undefined,
        clips: config.clips,
        onCall: receive,
      });
  let stopMonitor: ReturnType<typeof startReceptionMonitor> | undefined;
  let stopping = false;

  function receive(call: Page) {
    if (stopping) return;
    try {
      const sourceId = db.collection("pagerEvents").doc().id;
      if (call.type !== PageType.TONE) outbox.save(call, sourceId);
      logInfo(
        `Received call ${sourceId}; receivedAt=${call.receivedAt}; RIC=${String(call.ric).padStart(7, "0")}; function=${call.function}; type=${call.type}; content=${JSON.stringify(call.content)}`,
      );
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Unexpected error";
      logError(`Reception storage failed: ${reason}`);
      void stop(1);
    }
  }

  async function stop(exitCode = 0) {
    if (stopping) return;
    stopping = true;
    logInfo("Stopping Subpager");

    // In-flight uploads and health checks can still send alerts.
    await Promise.all([
      outbox.stop(),
      stopProcessor(),
      receiver?.stop(),
      stopMonitor?.(),
    ]);
    await pushes.stop();
    await db.terminate();
    process.exit(exitCode);
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => void stop());
  logInfo(
    `Subpager Firestore: ${config.firebase.projectId}. Receiver: ${receiverId}; radio=${noRadio ? "disabled" : config.radio.frequencyHz}; outbox=${config.outbox}`,
  );
  outbox.upload();

  if (receiver) {
    try {
      await receiver.start();
    } catch (error) {
      if (stopping) return;
      logError(errorMessage(error));
      return stop(1);
    }
  }

  if (stopping) return;
  stopMonitor = startReceptionMonitor(db, pushes, receiverId, () =>
    receiver?.status(),
  );
}

main().catch((error) => {
  logError(error instanceof Error ? error.message : "Unexpected error");
  process.exitCode = 1;
});
