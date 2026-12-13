import { showsContent, type Region } from "../../shared/message-filters";
import type {
  Firestore,
  QueryDocumentSnapshot,
} from "firebase-admin/firestore";
import type { PushRecipient } from "./notifications/delivery";

// Share one user subscription between ingestion and push authorization.
export class FirestoreUsers {
  private documents = new Map<string, QueryDocumentSnapshot>();
  private connected = false;
  private stopped = false;
  private unsubscribe?: () => void;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private waiting?: PromiseWithResolvers<void>;

  constructor(private db: Firestore) {}

  get isConnected() {
    return this.connected;
  }

  ready(): Promise<void> {
    if (this.stopped) return Promise.reject(new Error("User registry stopped"));
    if (this.connected) return Promise.resolve();
    if (this.reconnectTimer)
      return Promise.reject(new Error("User listener disconnected"));
    this.waiting ??= Promise.withResolvers<void>();
    const { promise } = this.waiting;
    if (!this.unsubscribe) this.listen();
    return promise;
  }

  private listen() {
    this.unsubscribe = this.db.collection("users").onSnapshot(
      (snapshot) => {
        if (this.stopped) return;
        this.documents = new Map(snapshot.docs.map((doc) => [doc.id, doc]));
        this.connected = true;
        this.waiting?.resolve();
        this.waiting = undefined;
      },
      () => {
        if (this.stopped) return;
        this.connected = false;
        this.unsubscribe?.();
        this.unsubscribe = undefined;
        this.waiting?.reject(new Error("User listener disconnected"));
        this.waiting = undefined;
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = undefined;
          this.listen();
        }, 30_000);
      },
    );
  }

  private requireConnected() {
    if (this.stopped || !this.connected)
      throw new Error("User listener disconnected");
  }

  private eligibleToken(
    doc: QueryDocumentSnapshot,
    kind: "downtime" | undefined,
    content: string,
    region: Region,
  ) {
    if (doc.get("approved") !== true) return;
    if (kind === "downtime") {
      // Existing installations used notifyDowntime before the maintainer role.
      if ((doc.get("maintainer") ?? doc.get("notifyDowntime")) !== true) return;
    } else if (
      doc.get("disabledRegions")?.includes(region) ||
      !showsContent(content, doc.data())
    )
      return;
    const token: unknown = doc.get("expoPushToken");
    if (typeof token === "string" && token) return token;
  }

  recipients(
    kind?: "downtime",
    content = "",
    nextAttempt = Date.now(),
    region: Region = "unknown",
  ): PushRecipient[] {
    this.requireConnected();
    const recipients: PushRecipient[] = [];
    for (const doc of this.documents.values()) {
      const token = this.eligibleToken(doc, kind, content, region);
      if (!token) continue;
      recipients.push({
        deviceId: doc.id,
        expoPushToken: token,
        tokenUpdatedAt: doc.updateTime,
        state: "pending",
        nextAttempt,
        attempts: 0,
      });
    }
    return recipients;
  }

  authorized(
    recipient: PushRecipient,
    kind?: "downtime",
    content = "",
    region: Region = "unknown",
  ) {
    this.requireConnected();
    const device = this.documents.get(recipient.deviceId);
    if (!device) return false;
    const token = this.eligibleToken(device, kind, content, region);
    return !!token && token === recipient.expoPushToken;
  }

  pagerSettings(recipient: PushRecipient) {
    const device = this.documents.get(recipient.deviceId)!;
    const disabledRegions: Region[] = device.get("disabledRegions") ?? [];
    const level: unknown = device.get("iosPagerAlerts");
    return {
      disabledRegions,
      androidPagerRows: device.get("androidPagerRows") === true,
      iosPagerAlerts:
        level === "critical" || level === "time-sensitive" ? level : null,
    };
  }

  stop() {
    this.stopped = true;
    this.connected = false;
    clearTimeout(this.reconnectTimer);
    this.unsubscribe?.();
    this.waiting?.reject(new Error("User registry stopped"));
    this.waiting = undefined;
  }
}
