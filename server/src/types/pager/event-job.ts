import type { DocumentReference } from "firebase-admin/firestore";
import type { PagerReception } from "@shared/events";
import type { SpinReport } from "@/types/spin/catalog";

export enum EventJobState {
  // Extract a location from the original message.
  LOCATION = "location",
  // Match when the catalog contains new evidence.
  WAITING = "waiting",
}

export interface EventJob {
  active: true; // Read by the worker query.
  state: EventJobState;
  expiresAt: number;
  nextAttempt: number;
  leaseUntil: number; // Zero when unclaimed.
  failures: number; // Counted on claim, so a crashed worker counts too.
  reviewEventId?: string;
  checkedRevision?: string; // Last catalog checked for this dispatch time.
  checkedReports?: string[]; // Individual report hashes, retained across catalog changes.
}

export interface EventClaim extends EventJob {
  id: string;
  content: string;
  receptions: PagerReception[];
  location?: string | null;
  spinRejectedEventIds?: string[];
  claimId: string;
  eventRef: DocumentReference;
}

export interface SpinMatch {
  revision: string;
  checkedReports: string[];
  match?: SpinReport;
  invalid: boolean;
}

export type EventResult =
  | { location: string | null }
  | SpinMatch
  | { nextAttempt: number; failures: number };

export type QueuedEvent = EventJob & { id: string };
