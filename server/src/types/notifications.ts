import type { Timestamp, DocumentReference } from "firebase-admin/firestore";
import type { PagerReception } from "@shared/events";
import type { Region } from "@shared/event-filters";

export interface PushSession {
  id: string;
  start: number;
  title: string;
  rowRegions: Region[];
  revision: number;
}

export interface PagerAlert {
  previous?: PushSession;
  batch: "new" | "earlier" | "existing";
  sourceId: string;
  body: string;
  reception: PagerReception;
  receptions: PagerReception[];
  now: number;
}

export type PushPhase = "pending" | "receipt";

export interface PushRecipient {
  deviceId: string;
  expoPushToken: string;
  tokenUpdatedAt: Timestamp;
  state: PushPhase | "sent" | "failed" | "expired";
  nextAttempt: number;
  attempts: number;
  ticketId?: string;
  receiptExpiresAt?: number;
  lastError?: string;
}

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

export interface ExpoResult {
  status: "ok" | "error";
  id?: string;
  details?: { error?: string };
}
