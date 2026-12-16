declare module "fili" {
  export class CalcCascades {
    lowpass(options: {
      order: number;
      characteristic: "butterworth";
      Fs: number;
      Fc: number;
    }): object[];
  }

  export class IirFilter {
    constructor(stages: object[]);
    singleStep(sample: number): number;
  }
}
