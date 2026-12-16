import { PageType } from "@/types/pager/page";
import { loadConfig } from "@/config";
import { RadioReceiver } from "@/radio";
import { Outbox } from "@/pager/outbox";
import { FirebaseBackend } from "@/firestore/backend";
import { startProcessor } from "@/processor";
import { createErrorReporter, logError, logInfo } from "@/log";
import { dirname, join } from "node:path";
import { ReceptionMonitor } from "@/notifications/downtime";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

async function recoverUsb() {
  const { stdout } = await promisify(execFile)(
    "doas",
    [
      "-n",
      "/usr/bin/timeout",
      "-s",
      "TERM",
      "-k",
      "2",
      "8",
      "/usr/local/bin/bun",
      "--cwd=/",
      "--no-env-file",
      "--config=/dev/null",
      "/usr/local/lib/subpager/recover-usb.ts",
    ],
    { cwd: "/", maxBuffer: 4096 },
  );
  if (stdout.trim()) logInfo(stdout.trim());
}

async function main() {
  const config = await loadConfig();
  const { receiverId } = config;
  const noRadio = process.env.SUBPAGER_NO_RADIO === "1";
  const client = await FirebaseBackend.open(config.firebase);
  const outbox = new Outbox(config.outbox, client);
  const stopProcessor = startProcessor(
    client.db,
    join(dirname(config.outbox), "spin-candidates.json"),
  );
  client.users.start();
  let receiver: RadioReceiver | undefined;
  const receptionMonitor = new ReceptionMonitor(
    client.db,
    client.users,
    receiverId,
  );
  const reportDowntime = createErrorReporter("Reception monitoring");
  let monitorTimer: ReturnType<typeof setInterval> | undefined;
  let monitoring: Promise<void> | undefined;
  let stopping = false;
  logInfo(
    `Subpager Firestore: ${config.firebase.projectId}. Receiver: ${receiverId}; radio=${noRadio ? "disabled" : config.radio.frequencyHz}; outbox=${config.outbox}`,
  );
  const stop = async (exitCode = 0) => {
    if (stopping) return;
    stopping = true;
    logInfo("Stopping Subpager");
    clearInterval(monitorTimer);
    await Promise.all([
      outbox.stop(),
      stopProcessor(),
      receiver?.stop(),
      monitoring,
    ]);
    await client.users.stop();
    await client.db.terminate();
    process.exit(exitCode);
  };
  process.once("SIGINT", () => {
    void stop();
  });
  process.once("SIGTERM", () => {
    void stop();
  });
  outbox.upload();
  if (!noRadio) {
    receiver = new RadioReceiver({
      ...config.radio,
      recoverUsb:
        process.env.SUBPAGER_USB_RECOVERY === "1" ? recoverUsb : undefined,
      clips: config.clips,
      onCall: (call) => {
        if (stopping) return;
        try {
          const sourceId = client.db.collection("pagerEvents").doc().id;
          if (call.type !== PageType.TONE) outbox.save(call, sourceId);
          logInfo(
            `Received call ${sourceId}; receivedAt=${call.receivedAt}; RIC=${String(call.ric).padStart(7, "0")}; function=${call.function}; type=${call.type}; content=${JSON.stringify(call.content)}`,
          );
        } catch (error) {
          logError(
            `Reception storage failed: ${error instanceof Error ? error.message : "Unexpected error"}`,
          );
          void stop(1);
        }
      },
    });
    try {
      await receiver.start();
    } catch (error) {
      if (stopping) return;
      logError(error instanceof Error ? error.message : String(error));
      return stop(1);
    }
  }
  if (stopping) return;
  const checkReception = () => {
    if (stopping || monitoring) return;
    monitoring = receptionMonitor
      .check(receiver?.status())
      .then(
        () => reportDowntime(null),
        (error) =>
          reportDowntime(
            error instanceof Error ? error.message : String(error),
          ),
      )
      .finally(() => {
        monitoring = undefined;
      });
  };
  monitorTimer = setInterval(checkReception, 60_000);
  checkReception();
}

main().catch((error) => {
  logError(error instanceof Error ? error.message : "Unexpected error");
  process.exitCode = 1;
});
