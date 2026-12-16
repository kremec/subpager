import { BYTES_PER_SECOND, SAMPLE_RATE } from "@/radio/audio";

function wavHeader(pcmBytes: number): Buffer {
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
    this.data = Buffer.alloc(capacity);
  }

  push(chunk: Buffer): void {
    if (!this.capacity) return;
    chunk = chunk.subarray(-this.capacity);
    const first = Math.min(chunk.length, this.capacity - this.position);
    chunk.copy(this.data, this.position, 0, first);
    chunk.copy(this.data, 0, first);
    this.position = (this.position + chunk.length) % this.capacity;
    this.length = Math.min(this.capacity, this.length + chunk.length);
  }

  copyTo(output: Buffer) {
    // Once the ring wraps, the write position is the oldest sample.
    if (this.length < this.capacity)
      return this.data.copy(output, 0, 0, this.length);
    const first = this.data.copy(output, 0, this.position);
    return first + this.data.copy(output, first, 0, this.position);
  }
}

export function secondsToBytes(seconds: number): number {
  return Math.floor(seconds * SAMPLE_RATE) * 2;
}

/** A clip joins nearby calls and stops at a fixed maximum even during a long burst. */
export class CaptureWindow {
  private readonly data: Buffer;
  private length: number;
  private target = 0;

  constructor(
    history: PcmRing,
    private postBytes: number,
    maxBytes: number,
  ) {
    this.data = Buffer.allocUnsafe(maxBytes);
    this.length = history.copyTo(this.data);
    this.extend();
  }

  extend() {
    this.target = Math.min(this.length + this.postBytes, this.data.length);
  }

  get byteLength() {
    return this.length;
  }

  push(chunk: Buffer) {
    this.length += chunk.copy(
      this.data,
      this.length,
      0,
      this.target - this.length,
    );
    return this.length >= this.target;
  }

  wav() {
    return Buffer.concat([
      wavHeader(this.length),
      this.data.subarray(0, this.length),
    ]);
  }
}
