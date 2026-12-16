import type { SpinEvent } from "@shared/events";

export interface StoredSpinEvent extends SpinEvent {
  nextDetailAt: number;
  rssRevision?: string;
  observedAt?: number;
  descriptionAt?: number;
}
