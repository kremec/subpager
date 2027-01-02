import { lowpass, state, step } from "@audio/biquad";
import { Transform, type TransformCallback } from "node:stream";

export const SAMPLE_RATE = 22_050;
const POCSAG_LOW_PASS_HZ = 1_200;

// The two section Q values for a fourth-order Butterworth low-pass.
const butterworthQ = [0.541196100146197, 1.306562964876377];

export class PagerLowPass extends Transform {
  constructor(private readonly record?: (samples: Buffer) => void) {
    super();
  }

  private tail = Buffer.alloc(0);
  private readonly stages = butterworthQ.map((q) => ({
    coefficients: lowpass(POCSAG_LOW_PASS_HZ, q, SAMPLE_RATE),
    memory: state(),
  }));

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: TransformCallback,
  ) {
    // The pipe can split a 16-bit sample across chunks.
    const pcm = Buffer.concat([this.tail, chunk]);
    const length = pcm.length - (pcm.length % 2);
    this.tail = pcm.subarray(length);
    this.record?.(pcm.subarray(0, length));
    for (let offset = 0; offset < length; offset += 2) {
      let sample = pcm.readInt16LE(offset);
      for (const stage of this.stages)
        sample = step(stage.coefficients, stage.memory, sample);
      pcm.writeInt16LE(
        Math.max(-32768, Math.min(32767, Math.round(sample))),
        offset,
      );
    }
    callback(null, pcm.subarray(0, length));
  }
}
