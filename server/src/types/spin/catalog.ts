import type { SpinEvent } from "@shared/events";

export interface SpinReport {
  event: SpinEvent;
  hash: string;
}

export interface SpinRegions {
  value: { items: { naziv: string }[] }[];
}
