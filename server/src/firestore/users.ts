import { watchQuery } from "@/firestore/watch-query";
import { showsContent, type Region } from "@shared/event-filters";
import type {
  Firestore,
  QueryDocumentSnapshot,
} from "firebase-admin/firestore";
import type { Alert } from "@/types/notifications/push-job";
import {
  PushState,
  type PushRecipient,
} from "@/types/notifications/push-recipient";

// Share one user subscription between ingestion and push authorization.
export class FirestoreUsers {
  private documents?: Map<string, QueryDocumentSnapshot>;
  private waiting?: PromiseWithResolvers<void>;
  private unsubscribe?: () => void;

  constructor(private db: Firestore) {}

  start() {
    this.unsubscribe = watchQuery(
      "users",
      this.db.collection("users"),
      (docs) => {
        this.documents = docs && new Map(docs.map((doc) => [doc.id, doc]));
        if (docs) this.waiting?.resolve();
        else this.waiting?.reject(new Error("User listener disconnected"));
        this.waiting = undefined;
      },
    );
  }

  stop() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.documents = undefined;
    this.waiting?.reject(new Error("User registry stopped"));
    this.waiting = undefined;
  }

  get isConnected() {
    return !!this.documents;
  }

  async ready() {
    if (this.documents) return;
    if (!this.unsubscribe) throw new Error("User registry stopped");
    this.waiting ??= Promise.withResolvers<void>();
    return this.waiting.promise;
  }

  private get devices() {
    if (!this.documents) throw new Error("User listener disconnected");
    return this.documents;
  }

  private eligibleToken(
    doc: QueryDocumentSnapshot,
    { kind, body, region = "unknown" }: Alert,
  ) {
    if (doc.get("approved") !== true) return;
    if (kind === "downtime") {
      if (doc.get("maintainer") !== true) return;
    } else if (
      doc.get("disabledRegions")?.includes(region) ||
      !showsContent(body, doc.data())
    )
      return;
    const token: unknown = doc.get("expoPushToken");
    if (typeof token === "string" && token) return token;
  }

  recipients(alert: Alert, nextAttempt = Date.now()): PushRecipient[] {
    const recipients: PushRecipient[] = [];
    for (const doc of this.devices.values()) {
      const token = this.eligibleToken(doc, alert);
      if (!token) continue;
      recipients.push({
        deviceId: doc.id,
        expoPushToken: token,
        tokenUpdatedAt: doc.updateTime,
        state: PushState.PENDING,
        nextAttempt,
        attempts: 0,
      });
    }
    return recipients;
  }

  authorized(recipient: PushRecipient, alert: Alert) {
    const device = this.devices.get(recipient.deviceId);
    if (!device) return false;
    const token = this.eligibleToken(device, alert);
    return !!token && token === recipient.expoPushToken;
  }

  pagerSettings(recipient: PushRecipient) {
    const device = this.devices.get(recipient.deviceId)!;
    const disabledRegions: Region[] = device.get("disabledRegions") ?? [];
    const level: unknown = device.get("iosPagerAlerts");
    return {
      disabledRegions,
      androidPagerRows: device.get("androidPagerRows") === true,
      iosPagerAlerts:
        level === "critical" || level === "time-sensitive" ? level : null,
    };
  }
}
