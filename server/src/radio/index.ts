import { pipeline } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { createErrorReporter, logInfo } from "@/log";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { PagerLowPass } from "@/radio/audio";
import { ClipRecorder } from "@/radio/clip";
import { multimonArgs, parseDecoderLine, rtlFmArgs } from "@/radio/decoder";
import type { ReceiverOptions } from "@/types/radio/receiver-options";
import { RadioStatus, type RadioState } from "@/types/radio/radio-state";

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
  private report = createErrorReporter("Receiver");
  private diagnostic = createErrorReporter("Radio diagnostic");
  private clips?: ClipRecorder;
  private state: RadioState = {
    state: RadioStatus.STOPPED,
    error: null,
    lastAudioAt: null,
    restartCount: 0,
  };

  constructor(private readonly options: ReceiverOptions) {
    if (options.clips.enabled)
      this.clips = new ClipRecorder(options, this.diagnostic);
  }

  status(): RadioState {
    return { ...this.state };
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
      try {
        await this.listen(() => {
          initial = false;
          started.resolve();
        });
      } catch (error) {
        if (signal.aborted) break;
        if (initial) throw error;
        this.state.state = RadioStatus.RESTARTING;
        this.state.error =
          error instanceof Error ? error.message : String(error);
        this.report(this.state.error);
        const retryMs = Math.min(30_000, 1000 * 2 ** ++this.state.restartCount);
        await delay(retryMs, undefined, { signal }).catch(() => {});
      }
    }
    started.resolve();
  }

  private async listen(started: () => void) {
    const { signal } = this.shutdown;
    this.state.state = RadioStatus.STARTING;
    this.state.error = null;
    this.state.lastAudioAt = null;
    const decoder = spawn(this.options.multimonPath, multimonArgs());
    let rtl: ChildProcessWithoutNullStreams | undefined;
    const session = new AbortController();
    const stop = () => session.abort();
    signal.addEventListener("abort", stop, { once: true });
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
    const watchdog = setTimeout(
      () => fail("Receiver audio stalled: no PCM samples received"),
      30_000,
    );
    try {
      rtl = spawn(this.options.rtlFmPath, rtlFmArgs(this.options));
      watch("multimon-ng", decoder);
      watch("rtl_fm", rtl);
      await Promise.all([once(decoder, "spawn"), once(rtl, "spawn")]);
      session.signal.throwIfAborted();
      const audio = new PagerLowPass();
      audio.on("data", (pcm: Buffer) => {
        if (session.signal.aborted || !pcm.length) return;
        watchdog.refresh();
        this.audio(pcm);
      });
      pipeline(rtl.stdout, audio, decoder.stdin, (error) => {
        if (!error || session.signal.aborted) return;
        // The input pipe can break before the final decoded lines arrive.
        // Let the decoder's close event end the session after stdout drains.
        this.diagnostic("Receiver audio: " + error.message);
        void terminate(decoder);
      });
      createInterface({ input: decoder.stdout }).on("line", (line) => {
        if (session.signal.aborted) return;
        const call = parseDecoderLine(line);
        if (!call) return;
        this.clips?.record(call);
        this.options.onCall(call);
      });
      this.state.state = RadioStatus.RUNNING;
      started();
      if (!session.signal.aborted) await once(session.signal, "abort");
      session.signal.throwIfAborted();
    } finally {
      session.abort();
      clearTimeout(watchdog);
      signal.removeEventListener("abort", stop);
      this.clips?.reset(this.state.lastAudioAt);
      await Promise.all([terminate(rtl), terminate(decoder)]);
    }
  }

  private audio(pcm: Buffer): void {
    const firstAudio = this.state.lastAudioAt === null;
    this.state.lastAudioAt = new Date().toISOString();
    if (firstAudio) {
      this.state.restartCount = 0;
      this.report(null);
      logInfo(`Receiver PCM resumed: ${this.state.lastAudioAt}`);
    }
    this.clips?.push(pcm, this.state.lastAudioAt);
  }

  async stop() {
    this.shutdown.abort();
    await this.running;
    await this.clips?.drain();
    this.state.state = RadioStatus.STOPPED;
  }
}
