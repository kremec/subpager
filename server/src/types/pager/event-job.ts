import type { DocumentReference, UpdateData } from "firebase-admin/firestore";
import type { PagerReception } from "@shared/events";
import type { SpinReport } from "@/types/spin/catalog";

export enum EventJobState {
  // Extract a location from the original message.
  LOCATION = "location",
  // Retry matching once after a failed GURS lookup.
  LOOKUP = "lookup",
  // Match when the catalog contains new evidence.
  WAITING = "waiting",
  // Inactive after a permanent error or exhausted retries.
  FAILED = "failed",
}

export interface EventJob {
  active: boolean; // Only active jobs appear in the worker query.
  state: EventJobState;
  expiresAt: number;
  nextAttempt: number;
  leaseUntil: number; // Zero when unclaimed. An expired lease counts as a failure.
  failures: number;
  reviewEventId?: string;
  checkedRevision?: string; // Last catalog checked for this dispatch time.
  checkedReports?: string[]; // Individual report hashes, retained across catalog changes.
  lastError?: string;
}

export interface EventClaim extends EventJob {
  id: string;
  content: string;
  receptions: PagerReception[];
  location?: string | null;
  spinRejectedEventIds?: string[];
  claimId: string;
  jobRef: DocumentReference;
  eventRef: DocumentReference;
}

export interface SpinMatch {
  revision: string;
  checkedReports: string[];
  match?: SpinReport;
  invalid: boolean;
  retryLookup: boolean;
}

export type EventResult =
  | { location: string | null }
  | SpinMatch
  | { retry: UpdateData<EventJob> };

export type QueuedEvent = EventJob & { id: string };
