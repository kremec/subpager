export interface MessagePreferences {
  showTestMessages: boolean;
  showVajaMessages: boolean;
  disabledRegions: string[];
}

export interface PagerMessage {
  id: string;
  receptions: {
    ric: number;
    time: string;
    unitName?: string;
    region?: string;
  }[];
  function: number;
  type: "alpha" | "numeric" | "tone";
  content: string;
  location?: string | null;
  spinEventId?: string | null;
  spinMatchStatus?: "provisional" | "confirmed" | null;
}

export interface SpinEvent {
  id: string;
  title: string;
  description: string;
  eventAt: string;
  municipality?: string | null;
  category?: string | null;
  reportedAtLocal?: string | null;
  latitude?: number | null;
  longitude?: number | null;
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

export interface CachedSync {
  initialized: boolean;
  cursor: SyncTimestamp;
}
