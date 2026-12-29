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
  type PushSession,
} from "@/types/notifications/push-notification";
import { showsContent } from "@shared/event-filters";

// Expo accepts 100 messages per request and 600 per second.
const BATCH_SIZE = 100;
const BATCH_INTERVAL_MS = 167;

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
  const loaded = Promise.withResolvers<void>();
  // Firestore reuses immutable QueryDocumentSnapshot instances for unchanged docs.
  const decodedDevices = new WeakMap<QueryDocumentSnapshot, Device | null>();
  let devices: Device[] = [];
  let nextBatchAt = 0;

  function decodeDevice(doc: QueryDocumentSnapshot) {
    const cached = decodedDevices.get(doc);
    if (cached !== undefined) return cached;
    const device = deviceSchema.safeParse(doc.data()).data ?? null;
    decodedDevices.set(doc, device);
    return device;
  }

  const approved = db.collection("users").where("approved", "==", true);
  const unsubscribe = watchQuery("users", approved, (docs) => {
    const next: Device[] = [];
    for (const doc of docs) {
      const device = decodeDevice(doc);
      if (device) next.push(device);
    }
    devices = next;
    loaded.resolve();
  });

  async function deliver(alert: PushNotification) {
    await loaded.promise;
    if (Date.now() >= alert.expiresAt) return;

    let latest: PushSession | undefined;
    // Revision 1 opens the Android card. Delay only updates to that card.
    if (alert.kind === PushKind.PAGER && alert.session.revision > 1) {
      await Bun.sleep(2000);
      if (Date.now() >= alert.expiresAt) return;
      const ref = db.collection("pushSessions").doc(alert.eventId);
      latest = (await ref.get()).data() as PushSession | undefined;
      if (latest?.id !== alert.session.id) return;
    }

    // Read the roster last. Users can revoke access or opt out while we wait.
    const recipients = devices.filter((device) => subscribed(device, alert));
    const requests = [];
    for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
      const at = Math.max(Date.now(), nextBatchAt);
      if (at >= alert.expiresAt) break;
      nextBatchAt = at + BATCH_INTERVAL_MS;
      await Bun.sleep(at - Date.now());
      const batch = recipients.slice(i, i + BATCH_SIZE);
      requests.push(
        sendPush(alert, batch, latest).catch((error) =>
          logError("Expo: " + error.message),
        ),
      );
    }
    await Promise.all(requests);
  }

  return {
    get hasMaintainers() {
      return devices.some((device) => device.maintainer);
    },
    send(alert: PushNotification) {
      const task = deliver(alert).catch((error) =>
        logError("Push failed: " + error.message),
      );
      sending.add(task);
      void task.then(() => sending.delete(task));
    },
    async stop() {
      unsubscribe();
      // Do not wait for a roster that never loaded.
      loaded.resolve();
      await Promise.all(sending);
    },
  };
}
