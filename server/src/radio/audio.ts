import { lowpass, state, step } from "@audio/biquad";
import { Transform, type TransformCallback } from "node:stream";

export const SAMPLE_RATE = 22_050;
export const BYTES_PER_SECOND = SAMPLE_RATE * 2;
export const POCSAG_LOW_PASS_HZ = 1_200;

// Two cascaded biquads form a fourth-order Butterworth low-pass.
// Coefficients are constant; each decoder run needs fresh filter state.
const first = lowpass(POCSAG_LOW_PASS_HZ, 0.541196100146197, SAMPLE_RATE);
const second = lowpass(POCSAG_LOW_PASS_HZ, 1.306562964876377, SAMPLE_RATE);

export class PagerLowPass extends Transform {
  private tail?: Buffer;
  private readonly firstState = state();
  private readonly secondState = state();

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: TransformCallback,
  ) {
    // The pipe can split a 16-bit sample across chunks.
    const input = this.tail ? Buffer.concat([this.tail, chunk]) : chunk;
    const length = input.length - (input.length % 2);
    this.tail =
      length === input.length ? undefined : Buffer.from(input.subarray(length));
    const output = Buffer.allocUnsafe(length);
    for (let offset = 0; offset < length; offset += 2) {
      const value = step(first, this.firstState, input.readInt16LE(offset));
      const sample = step(second, this.secondState, value);
      output.writeInt16LE(
        Math.max(-32768, Math.min(32767, Math.round(sample))),
        offset,
      );
    }
    callback(null, output);
  }
}
