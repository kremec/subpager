import { sendPush } from "@/notifications/expo";
import { logError } from "@/log";
import type { PushSession } from "@/types/notifications/push-session";
import { watchQuery } from "@/firestore/watch-query";
import { showsContent } from "@shared/event-filters";
import { deviceSchema, type Device } from "@/types/notifications/device";
import type {
  Firestore,
  QueryDocumentSnapshot,
} from "firebase-admin/firestore";
import {
  PushKind,
  type PushNotification,
} from "@/types/notifications/push-notification";

function approvedDevices(docs: QueryDocumentSnapshot[]) {
  const devices = new Map<string, Device>();
  for (const doc of docs) {
    const { data } = deviceSchema.safeParse(doc.data());
    if (data) devices.set(doc.id, data);
  }
  return devices;
}

function subscribed(device: Device, alert: PushNotification) {
  if (alert.kind === PushKind.DOWNTIME) return device.maintainer;
  return (
    !device.disabledRegions.includes(alert.region) &&
    showsContent(alert.body, device)
  );
}

// Share one approval and preference snapshot across pager and health alerts.
export class FirestoreUsers {
  private sending = new Set<Promise<void>>();
  private nextBatchAt = 0;
  private documents?: Map<string, Device>;
  private waiting?: PromiseWithResolvers<Map<string, Device>>;
  private unsubscribe?: () => void;

  constructor(private db: Firestore) {}

  start() {
    this.unsubscribe = watchQuery(
      "users",
      this.db.collection("users").where("approved", "==", true),
      (docs) => {
        this.documents = docs && approvedDevices(docs);
        if (this.documents) this.waiting?.resolve(this.documents);
        else this.waiting?.reject(new Error("User listener disconnected"));
        this.waiting = undefined;
      },
    );
  }

  async stop() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.waiting?.reject(new Error("User registry stopped"));
    this.waiting = undefined;
    await Promise.all(this.sending);
    this.documents = undefined;
  }

  get isConnected() {
    return !!this.documents;
  }

  private async ready() {
    if (this.documents) return this.documents;
    if (!this.unsubscribe) throw new Error("User registry stopped");
    this.waiting ??= Promise.withResolvers<Map<string, Device>>();
    return this.waiting.promise;
  }

  get hasMaintainers() {
    return (
      this.documents &&
      [...this.documents.values()].some((device) => device.maintainer)
    );
  }

  send(alert: PushNotification) {
    const task = this.deliver(alert).catch((error) =>
      logError("Push failed: " + error.message),
    );
    this.sending.add(task);
    void task.then(() => this.sending.delete(task));
  }

  private async deliver(alert: PushNotification) {
    const roster = await this.ready();
    if (Date.now() >= alert.expiresAt) return;
    const recipients = [...roster].filter(([, device]) =>
      subscribed(device, alert),
    );
    if (!recipients.length) return;

    let latest: PushSession | undefined;
    if (alert.kind === PushKind.PAGER && alert.session.revision > 1) {
      // Give Android time to display the first card. A peer may have added more rows.
      await Bun.sleep(2000);
      if (Date.now() >= alert.expiresAt) return;
      latest = (
        await this.db.collection("pushSessions").doc(alert.eventId).get()
      ).data() as PushSession | undefined;
      if (latest?.id !== alert.session.id) return;
    }

    // Expo accepts 100 messages per request and 600 messages per second.
    for (let i = 0; i < recipients.length; i += 100) {
      const now = Date.now();
      const start = Math.max(now, this.nextBatchAt);
      if (start >= alert.expiresAt) return;
      this.nextBatchAt = start + 167;
      if (start > now) await Bun.sleep(start - now);
      const devices: Device[] = [];
      for (const [id, previous] of recipients.slice(i, i + 100)) {
        const current = this.documents?.get(id);
        if (
          current?.expoPushToken === previous.expoPushToken &&
          subscribed(current, alert)
        )
          devices.push(current);
      }
      await sendPush(alert, devices, latest).catch((error) =>
        logError("Expo: " + error.message),
      );
    }
  }
}
