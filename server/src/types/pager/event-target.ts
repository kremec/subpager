import type {
  DocumentReference,
  DocumentSnapshot,
} from "firebase-admin/firestore";
import type { PagerReception } from "@shared/events";

export enum NotificationBatch {
  NEW = "new",
  EARLIER = "earlier",
  EXISTING = "existing",
}

export interface EventTarget {
  event: DocumentSnapshot;
  index: DocumentReference;
  key: string;
  content: string;
  receivedTime: number;
  reception: PagerReception;
  receptions: PagerReception[];
  batch: NotificationBatch;
}
