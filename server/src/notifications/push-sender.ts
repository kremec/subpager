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

export type PushSender = ReturnType<typeof startPushSender>;

export function startPushSender(db: Firestore) {
  const sending = new Set<Promise<void>>();
  let devices: DeviceSnapshot | undefined;
  let waiting: PromiseWithResolvers<DeviceSnapshot> | undefined;
  let nextBatchAt = 0;
  let stopped = false;

  const approved = db.collection("users").where("approved", "==", true);
  const unsubscribe = watchQuery("users", approved, (docs) => {
    devices = docs && approvedDevices(docs);
    if (devices) waiting?.resolve(devices);
    else waiting?.reject(new Error("User listener disconnected"));
    waiting = undefined;
  });

  async function ready() {
    if (devices) return devices;
    waiting ??= Promise.withResolvers<DeviceSnapshot>();
    return waiting.promise;
  }

  async function latestSession(eventId: string, expiresAt: number) {
    await Bun.sleep(2000);
    if (Date.now() >= expiresAt) return;
    const ref = db.collection("pushSessions").doc(eventId);
    return (await ref.get()).data() as PushSession | undefined;
  }

  async function deliver(alert: PushNotification) {
    const roster = await ready();
    if (Date.now() >= alert.expiresAt) return;
    const recipients = [...roster].filter(([, device]) =>
      subscribed(device, alert),
    );
    if (!recipients.length) return;

    let latest: PushSession | undefined;
    // Revision 1 opens the Android card. Delay only updates to that card.
    if (alert.kind === PushKind.PAGER && alert.session.revision > 1) {
      latest = await latestSession(alert.eventId, alert.expiresAt);
      if (latest?.id !== alert.session.id) return;
    }

    for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
      const now = Date.now();
      const start = Math.max(now, nextBatchAt);
      if (start >= alert.expiresAt) return;
      nextBatchAt = start + BATCH_INTERVAL_MS;
      if (start > now) await Bun.sleep(start - now);

      // While a batch waits, users can revoke access, switch devices or opt out.
      const current: Device[] = [];
      for (const [id, previous] of recipients.slice(i, i + BATCH_SIZE)) {
        const device = devices?.get(id);
        if (device?.expoPushToken !== previous.expoPushToken) continue;
        if (subscribed(device, alert)) current.push(device);
      }
      await sendPush(alert, current, latest).catch((error) =>
        logError("Expo: " + error.message),
      );
    }
  }

  return {
    get isConnected() {
      return !!devices;
    },
    get hasMaintainers() {
      return devices?.values().some((device) => device.maintainer);
    },
    send(alert: PushNotification) {
      if (stopped) return;
      const task = deliver(alert).catch((error) =>
        logError("Push failed: " + error.message),
      );
      sending.add(task);
      void task.then(() => sending.delete(task));
    },
    async stop() {
      stopped = true;
      unsubscribe();
      waiting?.reject(new Error("User registry stopped"));
      // Retain the last roster for in-flight batches.
      await Promise.all(sending);
      devices = undefined;
    },
  };
}
