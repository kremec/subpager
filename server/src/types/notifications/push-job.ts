import type { DocumentReference } from "firebase-admin/firestore";
import type { Region } from "@shared/event-filters";
import type { PushRecipient } from "@/types/notifications/push-recipient";
import type { PushSession } from "@/types/notifications/push-session";

export interface PushJob {
  active: boolean;
  eventId?: string;
  kind?: "downtime";
  title: string;
  body: string;
  pagerSessionId?: string;
  pagerRevision?: number;
  region?: Region;
  rowRegions?: Region[];
  expiresAt: number;
  nextAttempt: number;
  attempts: number;
  leaseUntil: number;
  recipients: PushRecipient[];
  lastError?: string;
}

export interface ClaimedPush extends PushJob {
  ref: DocumentReference;
  session?: PushSession;
  disableTokens: PushRecipient[];
}

export type Alert = Pick<PushJob, "body" | "kind" | "region">;
