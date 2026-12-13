import type { PagerReception, SpinEvent } from "@shared/pager-event";

export interface MessagePreferences {
  showTestMessages: boolean;
  showVajaMessages: boolean;
  disabledRegions: string[];
}

export interface PagerMessage {
  id: string;
  receptions: PagerReception[];
  content: string;
  location: string | null;
  spinEvent: SpinEvent | null;
}

export interface SyncTimestamp {
  seconds: number;
  nanoseconds: number;
}

export interface MessageChanges {
  messages: PagerMessage[];
  removedIds: string[];
  cursor: SyncTimestamp;
  reset: boolean;
}
