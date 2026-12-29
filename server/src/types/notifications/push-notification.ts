import type { Region } from "@shared/event-filters";

export enum PushKind {
  PAGER = "pager",
  DOWNTIME = "downtime",
}

export interface PushSession {
  id: string;
  start: number;
  correctedStarts?: Record<string, number>;
  title: string;
  // Each region belongs to the title line at the same index.
  rowRegions: Region[];
  revision: number;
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
