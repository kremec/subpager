import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { logInfo } from "@/log";
import {
  BYTES_PER_SECOND,
  POCSAG_LOW_PASS_HZ,
  SAMPLE_RATE,
} from "@/radio/audio";
import type { RadioConfig } from "@/types/config";
import type { Page } from "@/types/pager/page";
import type { ReceiverOptions } from "@/types/radio/receiver-options";

const headerBytes = 44;
const privateFile = { flag: "wx", mode: 0o600 };

function secondsToBytes(seconds: number): number {
  return Math.floor(seconds * SAMPLE_RATE) * 2;
}

interface ActiveClip {
  wav: Buffer<ArrayBuffer>;
  bytes: number;
  calls: Page[];
  startedAt: string;
}

/** Keeps a pre-roll ring and captures nearby decoded calls into private WAV clips. */
export class ClipRecorder {
  private readonly ring: Buffer;
  private readonly postBytes: number;
  private readonly maxBytes: number;
  private received = 0;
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
      clip.bytes += pcm.copy(clip.wav, clip.bytes);
      if (clip.bytes === clip.wav.length) this.flush(at);
    }

    const { ring, received } = this;
    const chunk = pcm.subarray(-ring.length);
    const first = chunk.copy(ring, received % ring.length);
    chunk.copy(ring, 0, first);
    this.received += chunk.length;
  }

  record(call: Page) {
    this.active ??= this.startClip();
    const { wav, bytes, calls } = this.active;
    calls.push(call);
    // Extend the current clip only as far as the latest call's post-roll.
    wav.buffer.resize(
      Math.min(bytes + this.postBytes, wav.buffer.maxByteLength),
    );
  }

  private startClip(): ActiveClip {
    // The write position is the oldest sample once the ring wraps.
    const { ring, received } = this;
    const length = Math.min(received, ring.length);
    const position = received % ring.length;
    const bytes = headerBytes + length;
    const wav = Buffer.from(
      new ArrayBuffer(bytes, { maxByteLength: headerBytes + this.maxBytes }),
    );
    const first = ring.copy(wav, headerBytes, position, length);
    ring.copy(wav, headerBytes + first, 0, position);
    return {
      wav,
      bytes,
      calls: [],
      startedAt: new Date(
        Date.now() - (length / BYTES_PER_SECOND) * 1000,
      ).toISOString(),
    };
  }

  reset(lastAudioAt: string | null) {
    if (lastAudioAt) this.flush(lastAudioAt);
    this.active = undefined;
    this.received = 0;
  }

  private flush(endedAt: string) {
    const clip = this.active;
    this.active = undefined;
    if (!clip || clip.bytes === headerBytes) return;
    // Avoid an unbounded write backlog if storage stalls while receiving.
    if (this.queued >= 8) {
      this.diagnostic("Skipped audio clip: eight writes are already pending");
      return;
    }
    writeWavHeader(clip.wav, clip.bytes - headerBytes);

    const { frequencyHz, device, gain, ppm, rtlFmPath, multimonPath, clips } =
      this.options;
    const radio = { frequencyHz, device, gain, ppm, rtlFmPath, multimonPath };
    const { directory } = clips;
    this.queued++;
    this.queue = this.queue
      .then(() => saveClip(clip, endedAt, directory, radio))
      .catch((error) => this.diagnostic(`Clip write failed: ${String(error)}`))
      .finally(() => {
        this.queued--;
      });
  }

  drain(): Promise<void> {
    return this.queue;
  }
}

async function saveClip(
  clip: ActiveClip,
  endedAt: string,
  directory: string,
  radio: RadioConfig,
) {
  const { wav, bytes, startedAt, calls } = clip;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(
    directory,
    `subpager-decoded-${endedAt.replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}.wav`,
  );
  await writeFile(path, wav.subarray(0, bytes), privateFile);
  const metadata = {
    path,
    reason: "decoded",
    startedAt,
    endedAt,
    bytes,
    calls,
    sampleRate: SAMPLE_RATE,
    format: "PCM16 mono little-endian",
    decoderVersion: "expected 1.6.1",
    audioFilter: {
      type: "butterworth-lowpass",
      order: 4,
      cutoffHz: POCSAG_LOW_PASS_HZ,
    },
    radio,
  };
  await writeFile(
    `${path}.json`,
    JSON.stringify(metadata, null, 2) + "\n",
    privateFile,
  );
  logInfo(`Saved decoded clip: ${path}`);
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
