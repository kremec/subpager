import type { Region } from "@shared/event-filters";

export enum PushKind {
  PAGER = "pager",
  DOWNTIME = "downtime",
}

export interface SessionTiming {
  id: string;
  start: number;
  correctedStarts?: Record<string, number>;
}

export interface PushSession extends SessionTiming {
  rows: { title: string; region: Region }[];
}

export type PushNotification = {
  body: string;
  expiresAt: number;
} & (
  | { kind: PushKind.DOWNTIME; title: string }
  | {
      kind: PushKind.PAGER;
      eventId: string;
      session: PushSession;
      region: Region;
    }
);
