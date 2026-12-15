import { Transform, type TransformCallback } from "node:stream";

export const SAMPLE_RATE = 22_050;
export const BYTES_PER_SECOND = SAMPLE_RATE * 2;
export const POCSAG_LOW_PASS_HZ = 1_200;

export function wavHeader(pcmBytes: number): Buffer {
  if (
    !Number.isSafeInteger(pcmBytes) ||
    pcmBytes < 0 ||
    pcmBytes % 2 ||
    pcmBytes > 0xffffffff - 36
  ) {
    throw new Error(
      "WAV data must contain complete 16-bit samples and fit a RIFF file",
    );
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(pcmBytes + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(BYTES_PER_SECOND, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmBytes, 40);
  return header;
}

/** A fixed byte ring avoids retaining a large backing Buffer through small slices. */
export class PcmRing {
  private readonly data: Buffer;
  private position = 0;
  private length = 0;

  constructor(readonly capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity % 2)
      throw new Error("Invalid PCM ring capacity");
    this.data = Buffer.alloc(capacity);
  }

  push(chunk: Buffer): void {
    if (chunk.length % 2)
      throw new Error("PCM chunks must contain complete samples");
    if (!this.capacity) return;
    chunk = chunk.subarray(-this.capacity);
    const first = Math.min(chunk.length, this.capacity - this.position);
    chunk.copy(this.data, this.position, 0, first);
    chunk.copy(this.data, 0, first);
    this.position = (this.position + chunk.length) % this.capacity;
    this.length = Math.min(this.capacity, this.length + chunk.length);
  }

  snapshot(): Buffer {
    const output = Buffer.alloc(this.length);
    const start = (this.position - this.length + this.capacity) % this.capacity;
    const first = Math.min(this.length, this.capacity - start);
    this.data.copy(output, 0, start, start + first);
    this.data.copy(output, first, 0, this.length - first);
    return output;
  }
}

/** Native process pipe chunks need not end on a sample boundary. */
export class PcmFramer {
  private tail: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Buffer {
    const input = this.tail.length ? Buffer.concat([this.tail, chunk]) : chunk;
    const length = input.length - (input.length % 2);
    this.tail = Buffer.from(input.subarray(length));
    return input.subarray(0, length);
  }
}

// Two biquads form a fourth-order Butterworth low-pass. POCSAG1200 needs the
// baseband data transitions, not the broadband FM hiss that perturbs its clock.
export class PagerLowPass extends Transform {
  private readonly framer = new PcmFramer();
  private readonly stages = [0.541196100146197, 1.306562964876377].map((q) => {
    const omega = (2 * Math.PI * POCSAG_LOW_PASS_HZ) / SAMPLE_RATE;
    const cosine = Math.cos(omega);
    const a0 = 1 + Math.sin(omega) / (2 * q);
    return {
      b0: (1 - cosine) / (2 * a0),
      b1: (1 - cosine) / a0,
      a1: (-2 * cosine) / a0,
      a2: (1 - Math.sin(omega) / (2 * q)) / a0,
      z1: 0,
      z2: 0,
    };
  });

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: TransformCallback,
  ) {
    const pcm = this.framer.push(chunk);
    const output = Buffer.allocUnsafe(pcm.length);
    for (let offset = 0; offset < pcm.length; offset += 2) {
      let sample = pcm.readInt16LE(offset);
      for (const stage of this.stages) {
        const filtered = stage.b0 * sample + stage.z1;
        stage.z1 = stage.b1 * sample - stage.a1 * filtered + stage.z2;
        stage.z2 = stage.b0 * sample - stage.a2 * filtered;
        sample = filtered;
      }
      output.writeInt16LE(
        Math.max(-32768, Math.min(32767, Math.round(sample))),
        offset,
      );
    }
    callback(null, output);
  }
}

export function secondsToBytes(seconds: number): number {
  return Math.floor(seconds * SAMPLE_RATE) * 2;
}

/** A clip joins nearby calls and stops at a fixed maximum even during a long burst. */
export class CaptureWindow {
  private readonly data: Buffer;
  private length: number;
  private target: number;

  constructor(
    pre: Buffer,
    postBytes: number,
    private readonly maxBytes: number,
  ) {
    this.data = Buffer.alloc(maxBytes);
    this.length = pre.copy(this.data);
    this.target = Math.min(pre.length + postBytes, maxBytes);
  }

  extend(postBytes: number): void {
    this.target = Math.min(this.length + postBytes, this.maxBytes);
  }

  get byteLength(): number {
    return this.length;
  }

  push(chunk: Buffer): boolean {
    const take = Math.min(chunk.length, this.target - this.length);
    this.length += chunk.copy(this.data, this.length, 0, take);
    return this.length >= this.target;
  }

  finish(): Buffer {
    return Buffer.from(this.data.subarray(0, this.length));
  }
}
