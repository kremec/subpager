import type { PagerReception, SpinEvent } from "@shared/pager-event";

export interface PagerMessage {
  id: string;
  receptions: PagerReception[];
  content: string;
  location: string | null;
  spinEvent: SpinEvent | null;
}

export interface MessageChanges {
  messages: PagerMessage[];
  removedIds: string[];
  cursor: { seconds: number; nanoseconds: number };
  reset: boolean;
}
