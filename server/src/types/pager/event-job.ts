import type { DocumentReference, UpdateData } from "firebase-admin/firestore";
import type { SpinEvent } from "@shared/events";
import type { SpinPager } from "@/types/spin/pager";

export enum EventJobState {
  LOCATION = "location",
  LOOKUP = "lookup",
  WAITING = "waiting",
  FAILED = "failed",
}

export interface EventJob {
  active: boolean;
  state: EventJobState;
  expiresAt: number;
  nextAttempt: number;
  leaseUntil: number;
  failures: number;
  reviewEventId?: string;
  checkedRevision?: string;
  checkedReports?: string[];
  lastError?: string;
}

export interface EventClaim extends EventJob, SpinPager {
  claimId: string;
  ref: DocumentReference;
  pager: DocumentReference;
}

export interface SpinMatch {
  revision: string;
  checkedReports: string[];
  match?: SpinEvent;
  invalid: boolean;
  deferred: boolean;
}

export type EventResult =
  | { location: string | null }
  | SpinMatch
  | { retry: UpdateData<EventJob> };

export type QueuedEvent = EventJob & { id: string };
export interface ScheduledJob {
  id: string;
  at: number;
}
