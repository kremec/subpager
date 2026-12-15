import { setTimeout as delay } from "node:timers/promises";
import { createErrorReporter, logInfo } from "../log";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  BYTES_PER_SECOND,
  CaptureWindow,
  PagerLowPass,
  POCSAG_LOW_PASS_HZ,
  PcmRing,
  secondsToBytes,
  wavHeader,
} from "./audio";
import { multimonArgs, parseDecoderLine, rtlFmArgs } from "./decoder";
import type { Page, RadioConfig } from "./decoder";

export interface ClipConfig {
  enabled: boolean;
  directory: string;
  preSeconds: number;
  postSeconds: number;
}

interface AudioClip {
  path: string;
  reason: "decoded";
  startedAt: string;
  endedAt: string;
  bytes: number;
  calls: Page[];
}

export interface RadioState {
  state: "stopped" | "starting" | "running" | "restarting";
  error: string | null;
  lastAudioAt: string | null;
  restartCount: number;
}

interface ReceiverOptions extends RadioConfig {
  recoverUsb?: () => Promise<void>;
  clips: ClipConfig;
  onCall: (call: Page) => void;
}

interface PendingClip {
  capture: CaptureWindow;
  calls: Page[];
  startedAt: string;
}

const RTL_STARTUP_LINE =
  /^(?:Found \d+ device\(s\):|\s+\d+: .+|Using device \d+: .+|Found .+ tuner|Tuner gain set to (?:automatic|[-\d.]+ dB)\.|Tuned to \d+ Hz\.|Oversampling (?:input|output) by: \d+x\.|Buffer size: [\d.]+ms|Exact sample rate is: [\d.]+ Hz|Sampling at \d+ S\/s\.|Output at \d+ Hz\.)$/;

async function terminate(
  child: ChildProcessWithoutNullStreams | undefined,
): Promise<void> {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
    }, 2_000);
    child.once("close", () => {
      clearTimeout(timeout);
      resolve();
    });
    child.kill();
  });
}

export class RadioReceiver {
  private shutdown = new AbortController();
  private running?: Promise<void>;
  private report = createErrorReporter("Receiver");
  private diagnostic = createErrorReporter("Radio diagnostic");
  private ring = new PcmRing(0);
  private pending: PendingClip | undefined;
  private fileQueue: Promise<void> = Promise.resolve();
  private queuedClips = 0;
  private state: RadioState = {
    state: "stopped",
    error: null,
    lastAudioAt: null,
    restartCount: 0,
  };

  constructor(private readonly options: ReceiverOptions) {}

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
        this.state.state = "restarting";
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
    const { clips } = this.options;
    this.state.state = "starting";
    this.state.error = null;
    this.state.lastAudioAt = null;
    this.ring = new PcmRing(
      clips.enabled ? secondsToBytes(clips.preSeconds) : 0,
    );
    const decoder = spawn(this.options.multimonPath, multimonArgs());
    let rtl: ChildProcessWithoutNullStreams | undefined;
    const done = Promise.withResolvers<string>();
    const stop = () => done.resolve("");
    signal.addEventListener("abort", stop, { once: true });
    const watchdog = setTimeout(
      () => done.resolve("Receiver audio stalled: no PCM samples received"),
      30_000,
    );
    let active = true;
    try {
      rtl = spawn(this.options.rtlFmPath, rtlFmArgs(this.options));
      const audio = rtl.stdout.pipe(new PagerLowPass());
      audio.on("data", (pcm: Buffer) => {
        if (!active || !pcm.length) return;
        watchdog.refresh();
        this.audio(pcm);
      });
      audio.on("error", (error) =>
        done.resolve("Audio filter: " + error.message),
      );
      decoder.stdin.on("error", (error) =>
        done.resolve("Decoder input: " + error.message),
      );
      audio.pipe(decoder.stdin);
      createInterface({ input: decoder.stdout }).on("line", (line) => {
        if (!active) return;
        const call = parseDecoderLine(line);
        if (!call) return;
        this.captureCall(call);
        this.options.onCall(call);
      });
      for (const [name, child] of [
        ["rtl_fm", rtl],
        ["multimon-ng", decoder],
      ] as const) {
        createInterface({ input: child.stderr }).on("line", (line) => {
          if (
            !line.trim() ||
            (name === "rtl_fm" && RTL_STARTUP_LINE.test(line))
          )
            return;
          this.diagnostic(`${name}: ${line.slice(0, 2000)}`);
        });
        child.on("error", (error) => done.resolve(`${name}: ${error.message}`));
        child.on("close", (code, signal) =>
          done.resolve(`${name} exited (${code ?? signal})`),
        );
      }
      await Promise.all([once(decoder, "spawn"), once(rtl, "spawn")]);
      this.state.state = "running";
      started();
      const reason = await done.promise;
      if (reason) throw new Error(reason);
    } finally {
      active = false;
      clearTimeout(watchdog);
      signal.removeEventListener("abort", stop);
      if (this.pending) this.saveClip(this.pending);
      this.pending = undefined;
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
    if (this.pending?.capture.push(pcm)) {
      this.saveClip(this.pending);
      this.pending = undefined;
    }
    this.ring.push(pcm);
  }

  private captureCall(call: Page): void {
    const config = this.options.clips;
    if (!config.enabled) return;
    if (this.pending) {
      this.pending.calls.push(call);
      this.pending.capture.extend(secondsToBytes(config.postSeconds));
    } else {
      const pre = this.ring.snapshot();
      this.pending = {
        capture: new CaptureWindow(
          pre,
          secondsToBytes(config.postSeconds),
          secondsToBytes(Math.max(30, config.preSeconds + config.postSeconds)),
        ),
        calls: [call],
        startedAt: new Date(
          Date.now() - (pre.length / BYTES_PER_SECOND) * 1_000,
        ).toISOString(),
      };
    }
  }

  private saveClip(pending: PendingClip): void {
    const config = this.options.clips;
    if (!pending.capture.byteLength) return;
    // Avoid an unbounded write backlog if storage stalls while receiving.
    if (this.queuedClips >= 8) {
      this.diagnostic("Skipped audio clip: eight writes are already pending");
      return;
    }
    const pcm = pending.capture.finish();
    const { startedAt, calls } = pending;
    const endedAt = this.state.lastAudioAt!;
    this.queuedClips++;
    this.fileQueue = this.fileQueue
      .then(async () => {
        await mkdir(config.directory, { recursive: true });
        const path = join(
          config.directory,
          `subpager-decoded-${endedAt.replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}.wav`,
        );
        await writeFile(path, Buffer.concat([wavHeader(pcm.length), pcm]), {
          flag: "wx",
          mode: 0o600,
        });
        const clip: AudioClip = {
          path,
          reason: "decoded",
          startedAt,
          endedAt,
          bytes: pcm.length + 44,
          calls,
        };
        await this.writeMetadata(clip);
        logInfo(`Saved decoded clip: ${path}`);
      })
      .catch((error) => this.diagnostic(`Clip write failed: ${String(error)}`))
      .finally(() => {
        this.queuedClips--;
      });
  }

  private async writeMetadata(clip: AudioClip): Promise<void> {
    const { frequencyHz, device, gain, ppm, rtlFmPath, multimonPath } =
      this.options;
    await writeFile(
      `${clip.path}.json`,
      JSON.stringify(
        {
          ...clip,
          sampleRate: 22_050,
          format: "PCM16 mono little-endian",
          decoderVersion: "expected 1.6.1",
          audioFilter: {
            type: "butterworth-lowpass",
            order: 4,
            cutoffHz: POCSAG_LOW_PASS_HZ,
          },
          radio: { frequencyHz, device, gain, ppm, rtlFmPath, multimonPath },
        },
        null,
        2,
      ) + "\n",
      { flag: "wx", mode: 0o600 },
    );
  }

  async stop() {
    this.shutdown.abort();
    await this.running;
    await this.fileQueue;
    this.state.state = "stopped";
  }
}
