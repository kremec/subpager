import type {
  Firestore,
  QueryDocumentSnapshot,
} from "firebase-admin/firestore";

import { watchQuery } from "@/firestore/watch-query";
import { logError } from "@/log";
import { sendPush } from "@/notifications/expo";
import { deviceSchema, type Device } from "@/types/notifications/device";
import {
  PushKind,
  type PushNotification,
} from "@/types/notifications/push-notification";
import type { PushSession } from "@/types/notifications/push-session";
import { showsContent } from "@shared/event-filters";

// Expo allows 100 messages per request and 600 per second across all alerts.
const BATCH_SIZE = 100;
const BATCH_INTERVAL_MS = 167;

type DeviceSnapshot = ReadonlyMap<string, Device>;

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

export class PushSender {
  private devices?: DeviceSnapshot;
  private waiting?: PromiseWithResolvers<DeviceSnapshot>;
  private unsubscribe?: () => void;
  private sending = new Set<Promise<void>>();
  private nextBatchAt = 0;

  constructor(private db: Firestore) {}

  start() {
    const approved = this.db.collection("users").where("approved", "==", true);
    this.unsubscribe = watchQuery("users", approved, (docs) => {
      this.devices = docs && approvedDevices(docs);
      if (this.devices) this.waiting?.resolve(this.devices);
      else this.waiting?.reject(new Error("User listener disconnected"));
      this.waiting = undefined;
    });
  }

  async stop() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.waiting?.reject(new Error("User registry stopped"));
    this.waiting = undefined;
    // Pending batches still need the last snapshot to recheck recipients.
    await Promise.all(this.sending);
    this.devices = undefined;
  }

  get isConnected() {
    return !!this.devices;
  }

  get hasMaintainers() {
    return (
      this.devices &&
      [...this.devices.values()].some((device) => device.maintainer)
    );
  }

  private async ready() {
    if (this.devices) return this.devices;
    if (!this.unsubscribe) throw new Error("User registry stopped");
    this.waiting ??= Promise.withResolvers<DeviceSnapshot>();
    return this.waiting.promise;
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
    // Revision 1 opens the Android card. Delay only updates to that card.
    if (alert.kind === PushKind.PAGER && alert.session.revision > 1) {
      latest = await this.latestSession(alert);
      if (!latest) return;
    }

    for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
      const now = Date.now();
      const start = Math.max(now, this.nextBatchAt);
      if (start >= alert.expiresAt) return;
      this.nextBatchAt = start + BATCH_INTERVAL_MS;
      if (start > now) await Bun.sleep(start - now);

      const batch = recipients.slice(i, i + BATCH_SIZE);
      const devices = this.currentRecipients(batch, alert);
      await sendPush(alert, devices, latest).catch((error) =>
        logError("Expo: " + error.message),
      );
    }
  }

  private async latestSession(
    alert: Extract<PushNotification, { kind: PushKind.PAGER }>,
  ) {
    await Bun.sleep(2000);
    if (Date.now() >= alert.expiresAt) return;

    // A peer may have added rows or started a new session for the same event.
    const ref = this.db.collection("pushSessions").doc(alert.eventId);
    const latest = (await ref.get()).data() as PushSession | undefined;
    if (latest?.id === alert.session.id) return latest;
  }

  private currentRecipients(
    batch: [string, Device][],
    alert: PushNotification,
  ) {
    // While a batch waits, users can revoke access, switch devices or opt out.
    const devices: Device[] = [];
    for (const [id, previous] of batch) {
      const current = this.devices?.get(id);
      if (current?.expoPushToken !== previous.expoPushToken) continue;
      if (subscribed(current, alert)) devices.push(current);
    }
    return devices;
  }
}
