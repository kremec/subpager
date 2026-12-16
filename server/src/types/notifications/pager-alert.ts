import type { PagerReception } from "@shared/events";
import type { PushSession } from "@/types/notifications/push-session";

export enum NotificationBatch {
  NEW = "new",
  EARLIER = "earlier",
  EXISTING = "existing",
}

export interface PagerAlert {
  previous?: PushSession;
  batch: NotificationBatch;
  sourceId: string;
  body: string;
  reception: PagerReception;
  receptions: PagerReception[];
  now: number;
}
