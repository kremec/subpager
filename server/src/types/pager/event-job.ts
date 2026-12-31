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
  // True narrows matching; false vetoes that classification during extraction.
  initialDispatch?: boolean;
  reviewEventId?: string;
  checkedRevision?: string; // Outdated catalog that must not trigger a review.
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
  candidateHashes: string[]; // Ordered evidence for this review only.
  checkedReports: string[];
  match?: SpinReport;
  invalid: boolean;
}

export type EventResult =
  | { location: string | null; initialDispatch: boolean }
  | SpinMatch
  | { nextAttempt: number; failures: number };
