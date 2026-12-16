import { CalcCascades, IirFilter } from "fili";
import { Transform, type TransformCallback } from "node:stream";

export const SAMPLE_RATE = 22_050;
export const BYTES_PER_SECOND = SAMPLE_RATE * 2;
export const POCSAG_LOW_PASS_HZ = 1_200;

// Fili counts biquad stages: two stages give the decoder a fourth-order low-pass.
export class PagerLowPass extends Transform {
  private tail?: Buffer;
  private readonly lowPass = new IirFilter(
    new CalcCascades().lowpass({
      order: 2,
      characteristic: "butterworth",
      Fs: SAMPLE_RATE,
      Fc: POCSAG_LOW_PASS_HZ,
    }),
  );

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
      const sample = this.lowPass.singleStep(input.readInt16LE(offset));
      output.writeInt16LE(
        Math.max(-32768, Math.min(32767, Math.round(sample))),
        offset,
      );
    }
    callback(null, output);
  }
}
