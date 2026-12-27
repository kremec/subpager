import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import type { Config } from "@/types/config";
import { createErrorReporter, errorMessage, logInfo } from "@/log";
import { PagerLowPass, SAMPLE_RATE } from "@/radio/audio";
import { recordClips } from "@/radio/clip";
import { parseDecoderLine } from "@/radio/decoder";
import { recoverUsb } from "@/radio/recover-usb";
import type { Page } from "@/types/pager/page";

const RTL_STARTUP_LINE =
  /^(?:Found \d+ device\(s\):|\s+\d+: .+|Using device \d+: .+|Found .+ tuner|Tuner gain set to (?:automatic|[-\d.]+ dB)\.|Tuned to \d+ Hz\.|Oversampling (?:input|output) by: \d+x\.|Buffer size: [\d.]+ms|Exact sample rate is: [\d.]+ Hz|Sampling at \d+ S\/s\.|Output at \d+ Hz\.)$/;

async function terminate(child: ChildProcessWithoutNullStreams) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  const closed = once(child, "close");
  const timeout = setTimeout(() => child.kill("SIGKILL"), 2_000);
  child.kill();
  await closed;
  clearTimeout(timeout);
}

export function startReceiver(config: Config, onCall: (call: Page) => void) {
  const { device, frequencyHz, ppm, gain, rtlFmPath, multimonPath } =
    config.radio;
  const gainArgs = gain === "auto" ? "" : ` -g ${gain}`;
  const rtlFmArgs = `-d ${device} -f ${frequencyHz} -M fm -s ${SAMPLE_RATE} -E dc -p ${ppm}${gainArgs} -`;
  const multimonArgs = "-q -c -a POCSAG1200 -t raw -f alpha -C SI --json -";

  const shutdown = new AbortController();
  const report = createErrorReporter("Receiver");
  const diagnostic = createErrorReporter("Radio diagnostic");
  const clips = config.clips.enabled
    ? recordClips(config, diagnostic)
    : undefined;
  let lastAudioAt = 0;
  let restarts = 0;

  // Run until the tuner or decoder fails, or the receiver stops.
  async function listen() {
    const session = new AbortController();
    const signal = AbortSignal.any([shutdown.signal, session.signal]);
    const fail = (reason: string) => session.abort(new Error(reason));
    const watchdog = setTimeout(
      () => fail("Receiver audio stalled: no PCM samples received"),
      30_000,
    );

    const children: ChildProcessWithoutNullStreams[] = [];
    function start(name: string, path: string, args: string) {
      const child = spawn(path, args.split(" "));
      children.push(child);
      child.on("error", (error) => fail(`${name}: ${error.message}`));
      child.on("close", (code, signal) =>
        fail(`${name} exited (${code ?? signal})`),
      );
      createInterface({ input: child.stderr }).on("line", (line) => {
        if (line.trim() && !RTL_STARTUP_LINE.test(line))
          diagnostic(`${name}: ${line}`);
      });
      return child;
    }

    try {
      const decoder = start("multimon-ng", multimonPath, multimonArgs);
      const tuner = start("rtl_fm", rtlFmPath, rtlFmArgs);
      await Promise.all([once(decoder, "spawn"), once(tuner, "spawn")]);
      const audio = new PagerLowPass();
      audio.on("data", (pcm: Buffer) => {
        if (signal.aborted) return;
        watchdog.refresh();
        if (!lastAudioAt) {
          restarts = 0;
          report(null);
          logInfo("Receiver PCM resumed");
        }
        lastAudioAt = Date.now();
        clips?.push(pcm);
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
        if (!call) return;
        clips?.record(call);
        onCall(call);
      });

      if (!signal.aborted) await once(signal, "abort");
      signal.throwIfAborted();
    } finally {
      session.abort();
      clearTimeout(watchdog);
      clips?.flush();
      lastAudioAt = 0;
      await Promise.all(children.map(terminate));
    }
  }

  async function supervise() {
    const { signal } = shutdown;
    while (!signal.aborted) {
      await recoverUsb().catch((error) =>
        diagnostic("USB recovery: " + String(error)),
      );
      if (signal.aborted) return;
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
    lastAudioAt: () => lastAudioAt,
    async stop() {
      shutdown.abort();
      await running;
      await clips?.written();
    },
  };
}
