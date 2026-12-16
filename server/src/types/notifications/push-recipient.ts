import type { Timestamp } from "firebase-admin/firestore";

export enum PushState {
  PENDING = "pending",
  RECEIPT = "receipt",
  SENT = "sent",
  FAILED = "failed",
  EXPIRED = "expired",
}

export type PushPhase = PushState.PENDING | PushState.RECEIPT;

export interface PushRecipient {
  deviceId: string;
  expoPushToken: string;
  tokenUpdatedAt: Timestamp;
  state: PushState;
  nextAttempt: number;
  attempts: number;
  ticketId?: string;
  receiptExpiresAt?: number;
  lastError?: string;
}
