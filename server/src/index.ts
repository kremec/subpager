import { loadConfig } from "./config";
import { RadioReceiver } from "./radio";
import { Outbox } from "./outbox";
import { FirebaseBackend, FirebaseWorker } from "./firebase";
import { FirestoreJobsProcessor } from "./processor";
import { createErrorReporter, logError, logInfo } from "./log";
import { dirname, join } from "node:path";
import { ReceptionMonitor } from "./notifications/downtime";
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
  const { receiverId = "main" } = config;
  const noRadio = process.env.SUBPAGER_NO_RADIO === "1";
  const client = await FirebaseBackend.open(config.firebase);
  const outbox = new Outbox(config.outbox);
  const worker = new FirebaseWorker(outbox, client);
  const processor = new FirestoreJobsProcessor(
    client.db,
    {
      openaiApiKey: process.env.OPENAI_API_KEY,
      spinRssUrl:
        process.env.SPIN_RSS_URL ?? "https://spin3.sos112.si/javno/ODApi/184",
      spinCachePath: join(dirname(config.outbox), "spin-candidates.json"),
      spinGroupId:
        process.env.SPIN_GROUP_ID === "0"
          ? undefined
          : Number(process.env.SPIN_GROUP_ID ?? 10015),
      expoAccessToken: process.env.EXPO_ACCESS_TOKEN,
    },
    client.users,
  );
  let receiver: RadioReceiver | undefined;
  const receptionMonitor = new ReceptionMonitor(
    client.db,
    client.users,
    receiverId,
  );
  const reportDowntime = createErrorReporter("Reception monitoring");
  let monitorTimer: ReturnType<typeof setInterval> | undefined;
  let monitoring = Promise.resolve();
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
      worker.stop(),
      processor.stop(),
      receiver?.stop(),
      monitoring,
    ]);
    await client.db.terminate();
    process.exit(exitCode);
  };
  process.once("SIGINT", () => {
    void stop();
  });
  process.once("SIGTERM", () => {
    void stop();
  });
  processor.start();
  worker.upload();
  if (!noRadio) {
    receiver = new RadioReceiver({
      ...config.radio,
      recoverUsb:
        process.env.SUBPAGER_USB_RECOVERY === "1" ? recoverUsb : undefined,
      clips: config.clips,
      onCall: (call) => {
        if (stopping) return;
        try {
          const reception = outbox.save(
            call,
            client.db.collection("pagerEvents").doc().id,
          );
          logInfo(
            `Received call ${reception.sourceId}; receivedAt=${call.receivedAt}; RIC=${String(call.ric).padStart(7, "0")}; function=${call.function}; type=${call.type}; content=${JSON.stringify(call.content)}`,
          );
          worker.upload();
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
    if (stopping) return;
    monitoring = receptionMonitor.check(receiver?.status()).then(
      () => reportDowntime(null),
      (error) =>
        reportDowntime(error instanceof Error ? error.message : String(error)),
    );
  };
  monitorTimer = setInterval(checkReception, 60_000);
  checkReception();
}

main().catch((error) => {
  logError(error instanceof Error ? error.message : "Unexpected error");
  process.exitCode = 1;
});
