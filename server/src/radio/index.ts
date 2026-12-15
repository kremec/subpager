import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  BYTES_PER_SECOND,
  CaptureWindow,
  PcmFramer,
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
  lastCallAt: string | null;
  restartCount: number;
}

interface ReceiverOptions extends RadioConfig {
  recoverUsb?: () => Promise<void>;
  clips: ClipConfig;
  onCall?: (call: Page) => void;
  onState?: (state: RadioState) => void;
  onClip?: (clip: AudioClip) => void | Promise<void>;
  onLog?: (message: string) => void;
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
  private rtl: ChildProcessWithoutNullStreams | undefined;
  private decoder: ChildProcessWithoutNullStreams | undefined;
  private desired = false;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private audioWatchdog: ReturnType<typeof setTimeout> | undefined;
  private ring = new PcmRing(0);
  private framer = new PcmFramer();
  private pending: PendingClip | undefined;
  private fileQueue: Promise<void> = Promise.resolve();
  private queuedClips = 0;
  private cleanup: Promise<void> = Promise.resolve();
  private stopping: Promise<void> | undefined;
  private recovering: Promise<void> = Promise.resolve();
  private state: RadioState = {
    state: "stopped",
    error: null,
    lastAudioAt: null,
    lastCallAt: null,
    restartCount: 0,
  };

  constructor(private readonly options: ReceiverOptions) {}

  status(): RadioState {
    return { ...this.state };
  }

  private update(state: Partial<RadioState>): void {
    Object.assign(this.state, state);
    this.options.onState?.(this.status());
  }

  async start(): Promise<void> {
    if (this.stopping) await this.stopping;
    if (this.desired) return;
    this.desired = true;
    try {
      await this.launch();
    } catch (error) {
      await this.stop();
      this.update({ error: String(error) });
      throw error;
    }
  }

  private async launch(): Promise<void> {
    this.recovering =
      this.options.recoverUsb?.().catch((error) => {
        this.options.onLog?.(`USB recovery: ${String(error)}`);
      }) ?? Promise.resolve();
    await this.recovering;
    if (!this.desired) return;
    this.update({ state: "starting", error: null, lastAudioAt: null });
    this.ring = new PcmRing(
      this.options.clips.enabled
        ? secondsToBytes(this.options.clips.preSeconds)
        : 0,
    );
    this.framer = new PcmFramer();
    const decoder = spawn(this.options.multimonPath, multimonArgs(), {
      stdio: "pipe",
      windowsHide: true,
    });
    const rtl = spawn(this.options.rtlFmPath, rtlFmArgs(this.options), {
      stdio: "pipe",
      windowsHide: true,
      // macOS libc otherwise buffers 512 KiB on Bun's socket-based stdout,
      // delaying 22050 Hz PCM by about 12 seconds. No extra utility is needed.
      env:
        process.platform === "darwin"
          ? { ...process.env, STDBUF1: "U", _STDBUF_O: "0" }
          : process.env,
    });
    this.decoder = decoder;
    this.rtl = rtl;
    const audio = rtl.stdout.pipe(new PagerLowPass());
    audio.on("data", (chunk: Buffer) => {
      if (rtl === this.rtl) this.audio(chunk);
    });
    audio.on("error", (error) => {
      if (rtl === this.rtl) this.failed(`Audio filter: ${error.message}`);
    });
    audio.pipe(decoder.stdin);
    decoder.stdin.on("error", (error) => {
      if (decoder === this.decoder)
        this.failed(`Decoder input: ${error.message}`);
    });
    const lines = createInterface({ input: decoder.stdout });
    lines.on("line", (line) => {
      if (decoder !== this.decoder) return;
      const call = parseDecoderLine(line);
      if (!call) return;
      this.state.lastCallAt = call.receivedAt;
      this.captureCall(call);
      this.options.onCall?.(call);
    });
    for (const [name, child] of [
      ["rtl_fm", rtl],
      ["multimon-ng", decoder],
    ] as const) {
      createInterface({ input: child.stderr }).on("line", (line) => {
        if (!line.trim() || (name === "rtl_fm" && RTL_STARTUP_LINE.test(line)))
          return;
        this.options.onLog?.(`${name}: ${line.slice(0, 2000)}`);
      });
      child.on("error", (error) => {
        if (child === this.rtl || child === this.decoder)
          this.failed(`${name}: ${error.message}`);
      });
      child.on("close", (code, signal) => {
        if (child === this.rtl || child === this.decoder)
          this.failed(`${name} exited (${code ?? signal})`);
      });
    }
    await Promise.all([once(decoder, "spawn"), once(rtl, "spawn")]);
    if (this.desired && rtl === this.rtl && decoder === this.decoder) {
      this.audioWatchdog = setTimeout(
        () => this.failed("Receiver audio stalled: no PCM samples received"),
        30_000,
      );
      this.update({ state: "running" });
    }
  }

  private failed(message: string): void {
    if (!this.desired || this.retry) return;
    clearTimeout(this.audioWatchdog);
    this.audioWatchdog = undefined;
    this.update({
      state: "restarting",
      error: message,
      restartCount: this.state.restartCount + 1,
    });
    const rtl = this.rtl;
    const decoder = this.decoder;
    this.rtl = this.decoder = undefined;
    this.cleanup = Promise.all([terminate(rtl), terminate(decoder)]).then(
      () => {},
    );
    this.flushClips();
    const retryMs = Math.min(
      30_000,
      1_000 * 2 ** Math.min(this.state.restartCount, 5),
    );
    this.retry = setTimeout(async () => {
      this.retry = undefined;
      await this.cleanup;
      if (!this.desired) return;
      try {
        await this.launch();
      } catch (error) {
        this.failed(String(error));
      }
    }, retryMs);
  }

  private audio(input: Buffer): void {
    const pcm = this.framer.push(input);
    if (!pcm.length) return;
    this.audioWatchdog?.refresh();
    const firstAudio = this.state.lastAudioAt === null;
    this.state.lastAudioAt = new Date().toISOString();
    if (firstAudio)
      this.options.onLog?.(`Receiver PCM resumed: ${this.state.lastAudioAt}`);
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
      this.options.onLog?.(
        "Skipped audio clip: eight writes are already pending",
      );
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
        await this.options.onClip?.(clip);
      })
      .catch((error) =>
        this.options.onLog?.(`Clip write failed: ${String(error)}`),
      )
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

  private flushClips(): void {
    if (this.pending) this.saveClip(this.pending);
    this.pending = undefined;
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.desired = false;
    clearTimeout(this.audioWatchdog);
    this.audioWatchdog = undefined;
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    const rtl = this.rtl;
    const decoder = this.decoder;
    this.rtl = this.decoder = undefined;
    this.stopping = (async () => {
      await Promise.all([terminate(rtl), terminate(decoder)]);
      await this.cleanup;
      await this.recovering;
      this.flushClips();
      await this.fileQueue;
      this.update({ state: "stopped" });
    })().finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }
}
