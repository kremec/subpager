import type { PagerReception } from "@shared/events";

export enum SessionPosition {
  NEW = "new",
  EARLIER = "earlier",
  EXISTING = "existing",
}

export interface EventChange {
  eventId: string;
  content: string;
  receivedTime: number;
  reception: PagerReception;
  receptions: PagerReception[];
  sessionPosition: SessionPosition;
}
