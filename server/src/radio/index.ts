import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { createErrorReporter, errorMessage, logInfo } from "@/log";
import { PagerLowPass, SAMPLE_RATE } from "@/radio/audio";
import { parseDecoderLine } from "@/radio/decoder";
import { startRecorder } from "@/radio/recordings";
import type { Page } from "@/types/pager/page";

export function readRadioSettings() {
  const {
    RECEIVER_ID: receiverId,
    RTL_FM_PATH: rtlFmPath,
    MULTIMON_PATH: multimonPath,
  } = process.env;
  if (!receiverId || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(receiverId))
    throw new Error("Missing or invalid RECEIVER_ID");
  if (!rtlFmPath || !Bun.which(rtlFmPath))
    throw new Error("Missing or invalid RTL_FM_PATH");
  if (!multimonPath || !Bun.which(multimonPath))
    throw new Error("Missing or invalid MULTIMON_PATH");
  return { receiverId, rtlFmPath, multimonPath };
}

// What rtl_fm prints on every normal start.
const startupLine =
  /^(Found |\s+\d+: |Using device |Tuner gain set to |Tuned to |Oversampling |Buffer size: |Exact sample rate is: |Sampling at |Output at )/;

async function terminate(child: ChildProcessWithoutNullStreams) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  const closed = once(child, "close");
  const timeout = setTimeout(() => child.kill("SIGKILL"), 2_000);
  child.kill();
  await closed;
  clearTimeout(timeout);
}

export function startReceiver(
  { receiverId, rtlFmPath, multimonPath }: ReturnType<typeof readRadioSettings>,
  onCall: (call: Page) => void,
) {
  // rtl_fm uses automatic gain when -g is omitted.
  const rtlFmArgs =
    `-d 0 -f 173250000 -M fm -s ${SAMPLE_RATE} -E dc -p 0 -`.split(" ");
  const multimonArgs =
    "-q -c -a POCSAG1200 -t raw -f alpha -C SI --json -".split(" ");

  const recorder = startRecorder();
  const shutdown = new AbortController();
  const report = createErrorReporter("Receiver");
  const diagnostic = createErrorReporter("Radio diagnostic");
  let lastAudioAt = 0;
  let restarts = 0;

  // Run until the tuner or decoder fails, or the receiver stops.
  async function listen() {
    const session = new AbortController();
    const signal = AbortSignal.any([shutdown.signal, session.signal]);
    const fail = (reason: string) => session.abort(new Error(reason));
    let watchdog = setTimeout(
      () => fail("Receiver audio stalled: no PCM samples received"),
      30_000,
    );

    const children: ChildProcessWithoutNullStreams[] = [];
    function start(name: string, path: string, args: string[]) {
      const child = spawn(path, args);
      children.push(child);
      child.on("error", (error) => fail(`${name}: ${error.message}`));
      createInterface({ input: child.stderr }).on("line", (line) => {
        if (line.trim() && !startupLine.test(line))
          diagnostic(`${name}: ${line}`);
      });
      return child;
    }

    try {
      const decoder = start("multimon-ng", multimonPath, multimonArgs);
      const tuner = start("rtl_fm", rtlFmPath, rtlFmArgs);
      let tunerExit: string | undefined;
      tuner.once("close", (code, exitSignal) => {
        if (signal.aborted) return;
        // The pipeline sends EOF. Give the decoder time to flush its last calls.
        tunerExit = `rtl_fm exited (${code ?? exitSignal})`;
        clearTimeout(watchdog);
        watchdog = setTimeout(fail, 2_000, tunerExit);
      });
      decoder.once("close", (code, exitSignal) =>
        fail(tunerExit ?? `multimon-ng exited (${code ?? exitSignal})`),
      );
      await Promise.all([once(decoder, "spawn"), once(tuner, "spawn")]);
      const audio = new PagerLowPass(recorder.newSession());
      audio.on("data", () => {
        if (signal.aborted) return;
        watchdog.refresh();
        if (!lastAudioAt) {
          restarts = 0;
          report(null);
          logInfo("Receiver PCM resumed");
        }
        lastAudioAt = Date.now();
      });
      pipeline(tuner.stdout, audio, decoder.stdin, (error) => {
        if (!error || signal.aborted) return;
        // The input pipe can break before the final decoded lines arrive.
        // Let the decoder's close event end the session after stdout drains.
        diagnostic("Receiver audio: " + error.message);
        void terminate(decoder);
      });
      createInterface({ input: decoder.stdout }).on("line", (line) => {
        const call = signal.aborted ? undefined : parseDecoderLine(line);
        if (call) onCall(call);
      });

      if (!signal.aborted) await once(signal, "abort");
      signal.throwIfAborted();
    } finally {
      session.abort();
      clearTimeout(watchdog);
      lastAudioAt = 0;
      await Promise.all(children.map(terminate));
    }
  }

  async function supervise() {
    const { signal } = shutdown;
    while (!signal.aborted) {
      try {
        await listen();
      } catch (error) {
        if (signal.aborted) return;
        report(errorMessage(error));
        const retryMs = Math.min(30_000, 1000 * 2 ** ++restarts);
        await delay(retryMs, undefined, { signal }).catch(() => {});
      }
    }
  }

  const running = supervise();
  return {
    receiverId,
    lastAudioAt: () => lastAudioAt,
    async stop() {
      shutdown.abort();
      await running;
      await recorder.stop();
    },
  };
}
