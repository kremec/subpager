import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { logInfo } from "@/log";
import {
  BYTES_PER_SECOND,
  POCSAG_LOW_PASS_HZ,
  SAMPLE_RATE,
} from "@/radio/audio";
import type { Page } from "@/types/pager/page";
import type { ReceiverOptions } from "@/types/radio/receiver-options";

const headerBytes = 44;

function secondsToBytes(seconds: number): number {
  return Math.floor(seconds * SAMPLE_RATE) * 2;
}

function writeWavHeader(buf: Buffer, pcmBytes: number): void {
  buf.write("RIFF", 0);
  buf.writeUInt32LE(pcmBytes + 36, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(BYTES_PER_SECOND, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(pcmBytes, 40);
}

interface ActiveClip {
  wav: Buffer;
  length: number;
  target: number;
  calls: Page[];
  startedAt: string;
}

/** Keeps a pre-roll ring and captures nearby decoded calls into private WAV clips. */
export class ClipRecorder {
  private readonly ring: Buffer;
  private readonly postBytes: number;
  private readonly maxBytes: number;
  private position = 0;
  private length = 0;
  private active?: ActiveClip;
  private queue = Promise.resolve();
  private queued = 0;

  constructor(
    private options: ReceiverOptions,
    private diagnostic: (message: string) => void,
  ) {
    const { preSeconds, postSeconds } = options.clips;
    this.ring = Buffer.alloc(secondsToBytes(preSeconds));
    this.postBytes = secondsToBytes(postSeconds);
    this.maxBytes = secondsToBytes(Math.max(30, preSeconds + postSeconds));
  }

  push(pcm: Buffer, at: string) {
    const clip = this.active;
    if (clip) {
      clip.length += pcm.copy(
        clip.wav,
        headerBytes + clip.length,
        0,
        clip.target - clip.length,
      );
      if (clip.length >= clip.target) this.flush(at);
    }

    const { ring, position } = this;
    const chunk = pcm.subarray(-ring.length);
    const first = chunk.copy(ring, position);
    chunk.copy(ring, 0, first);
    this.position = (position + chunk.length) % ring.length;
    this.length = Math.min(ring.length, this.length + chunk.length);
  }

  record(call: Page) {
    if (!this.active) {
      // The write position is the oldest sample once the ring wraps.
      const { ring, length, position } = this;
      const wav = Buffer.allocUnsafe(headerBytes + length + this.postBytes);
      const start = length === ring.length ? position : 0;
      const first = ring.copy(wav, headerBytes, start, length);
      ring.copy(wav, headerBytes + first, 0, start);
      this.active = {
        wav,
        length,
        target: 0,
        calls: [],
        startedAt: new Date(
          Date.now() - (length / BYTES_PER_SECOND) * 1000,
        ).toISOString(),
      };
    }
    const clip = this.active;
    clip.calls.push(call);
    clip.target = Math.min(clip.length + this.postBytes, this.maxBytes);
    // Only overlapping calls need the longer burst buffer.
    if (headerBytes + clip.target > clip.wav.length) {
      const burst = Buffer.allocUnsafe(headerBytes + this.maxBytes);
      clip.wav.copy(burst, 0, 0, headerBytes + clip.length);
      clip.wav = burst;
    }
  }

  reset(lastAudioAt: string | null) {
    if (lastAudioAt) this.flush(lastAudioAt);
    this.active = undefined;
    this.position = this.length = 0;
  }

  private flush(endedAt: string) {
    const clip = this.active;
    this.active = undefined;
    if (!clip?.length) return;
    // Avoid an unbounded write backlog if storage stalls while receiving.
    if (this.queued >= 8) {
      this.diagnostic("Skipped audio clip: eight writes are already pending");
      return;
    }
    writeWavHeader(clip.wav, clip.length);
    const wav = clip.wav.subarray(0, headerBytes + clip.length);
    const { startedAt, calls } = clip;
    const { frequencyHz, device, gain, ppm, rtlFmPath, multimonPath, clips } =
      this.options;
    const directory = clips.directory;
    this.queued++;
    this.queue = this.queue
      .then(async () => {
        await mkdir(directory, { recursive: true });
        const path = join(
          directory,
          `subpager-decoded-${endedAt.replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}.wav`,
        );
        await writeFile(path, wav, { flag: "wx", mode: 0o600 });
        const metadata = {
          path,
          reason: "decoded",
          startedAt,
          endedAt,
          bytes: wav.length,
          calls,
          sampleRate: SAMPLE_RATE,
          format: "PCM16 mono little-endian",
          decoderVersion: "expected 1.6.1",
          audioFilter: {
            type: "butterworth-lowpass",
            order: 4,
            cutoffHz: POCSAG_LOW_PASS_HZ,
          },
          radio: { frequencyHz, device, gain, ppm, rtlFmPath, multimonPath },
        };
        await writeFile(
          `${path}.json`,
          JSON.stringify(metadata, null, 2) + "\n",
          { flag: "wx", mode: 0o600 },
        );
        logInfo(`Saved decoded clip: ${path}`);
      })
      .catch((error) => this.diagnostic(`Clip write failed: ${String(error)}`))
      .finally(() => {
        this.queued--;
      });
  }

  drain(): Promise<void> {
    return this.queue;
  }
}
