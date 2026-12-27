import type { Region } from "@shared/event-filters";
import type { PushSession } from "@/types/notifications/push-session";

export enum PushKind {
  PAGER = "pager",
  DOWNTIME = "downtime",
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
