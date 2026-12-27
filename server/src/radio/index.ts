import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { createErrorReporter, errorMessage, logInfo } from "@/log";
import { PagerLowPass } from "@/radio/audio";
import { ClipRecorder } from "@/radio/clip";
import { multimonArgs, parseDecoderLine, rtlFmArgs } from "@/radio/decoder";
import type { RadioState } from "@/types/radio/radio-state";
import type { ReceiverOptions } from "@/types/radio/receiver-options";

const RTL_STARTUP_LINE =
  /^(?:Found \d+ device\(s\):|\s+\d+: .+|Using device \d+: .+|Found .+ tuner|Tuner gain set to (?:automatic|[-\d.]+ dB)\.|Tuned to \d+ Hz\.|Oversampling (?:input|output) by: \d+x\.|Buffer size: [\d.]+ms|Exact sample rate is: [\d.]+ Hz|Sampling at \d+ S\/s\.|Output at \d+ Hz\.)$/;

async function terminate(child?: ChildProcessWithoutNullStreams) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  const timeout = setTimeout(() => child.kill("SIGKILL"), 2_000);
  child.kill();
  await closed;
  clearTimeout(timeout);
}

export class RadioReceiver {
  private shutdown = new AbortController();
  private running?: Promise<void>;
  private reportError = createErrorReporter("Receiver");
  private diagnostic = createErrorReporter("Radio diagnostic");
  private clips?: ClipRecorder;
  private restartCount = 0;
  private error: string | null = null;
  private lastAudioAt: string | null = null;

  constructor(private readonly options: ReceiverOptions) {
    if (options.clips.enabled)
      this.clips = new ClipRecorder(options, this.diagnostic);
  }

  status(): RadioState {
    return { error: this.error, lastAudioAt: this.lastAudioAt };
  }

  start() {
    const started = Promise.withResolvers<void>();
    this.running = this.supervise(started).catch(started.reject);
    return started.promise;
  }

  private async supervise(started: PromiseWithResolvers<void>) {
    const { signal } = this.shutdown;
    let initial = true;

    while (!signal.aborted) {
      await this.options
        .recoverUsb?.()
        .catch((error) => this.diagnostic("USB recovery: " + String(error)));
      if (signal.aborted) break;

      this.error = null;
      try {
        await this.listen(() => {
          initial = false;
          started.resolve();
        });
      } catch (error) {
        if (signal.aborted) break;
        // The caller handles startup failures. Only retry a running receiver.
        if (initial) throw error;
        await this.waitForRestart(error);
      }
    }
    started.resolve();
  }

  private async waitForRestart(error: unknown) {
    this.error = errorMessage(error);
    this.reportError(this.error);

    this.restartCount++;
    const retryMs = Math.min(30_000, 1000 * 2 ** this.restartCount);
    const { signal } = this.shutdown;
    await delay(retryMs, undefined, { signal }).catch(() => {});
  }

  private async listen(onReady: () => void) {
    const { radio } = this.options;
    const session = new AbortController();
    const signal = AbortSignal.any([this.shutdown.signal, session.signal]);
    const fail = (reason: string) => session.abort(new Error(reason));

    const watch = (name: string, child: ChildProcessWithoutNullStreams) => {
      child.on("error", (error) => fail(`${name}: ${error.message}`));
      child.on("close", (code, signal) =>
        fail(`${name} exited (${code ?? signal})`),
      );
      createInterface({ input: child.stderr }).on("line", (line) => {
        if (!line.trim() || (name === "rtl_fm" && RTL_STARTUP_LINE.test(line)))
          return;
        this.diagnostic(`${name}: ${line.slice(0, 2000)}`);
      });
    };

    const decoder = spawn(radio.multimonPath, multimonArgs());
    let tuner: ChildProcessWithoutNullStreams | undefined;
    const watchdog = setTimeout(
      () => fail("Receiver audio stalled: no PCM samples received"),
      30_000,
    );

    try {
      tuner = spawn(radio.rtlFmPath, rtlFmArgs(radio));
      watch("multimon-ng", decoder);
      watch("rtl_fm", tuner);
      await Promise.all([once(decoder, "spawn"), once(tuner, "spawn")]);
      signal.throwIfAborted();

      const audio = new PagerLowPass();
      audio.on("data", (pcm: Buffer) => {
        if (signal.aborted || !pcm.length) return;
        watchdog.refresh();
        this.audio(pcm);
      });
      pipeline(tuner.stdout, audio, decoder.stdin, (error) => {
        if (!error || signal.aborted) return;
        // The input pipe can break before the final decoded lines arrive.
        // Let the decoder's close event end the session after stdout drains.
        this.diagnostic("Receiver audio: " + error.message);
        void terminate(decoder);
      });
      createInterface({ input: decoder.stdout }).on("line", (line) => {
        if (signal.aborted) return;
        const call = parseDecoderLine(line);
        if (!call) return;
        this.clips?.record(call);
        this.options.onCall(call);
      });

      onReady();
      if (!signal.aborted) await once(signal, "abort");
      signal.throwIfAborted();
    } finally {
      session.abort();
      clearTimeout(watchdog);
      this.clips?.reset(this.lastAudioAt);
      this.lastAudioAt = null;
      await Promise.all([terminate(tuner), terminate(decoder)]);
    }
  }

  private audio(pcm: Buffer): void {
    const firstAudio = this.lastAudioAt === null;
    this.lastAudioAt = new Date().toISOString();
    if (firstAudio) {
      this.restartCount = 0;
      this.reportError(null);
      logInfo(`Receiver PCM resumed: ${this.lastAudioAt}`);
    }
    this.clips?.push(pcm, this.lastAudioAt);
  }

  async stop() {
    this.shutdown.abort();
    await this.running;
    await this.clips?.drain();
  }
}
