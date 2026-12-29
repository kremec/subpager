import type {
  Firestore,
  QueryDocumentSnapshot,
} from "firebase-admin/firestore";

import { watchQuery } from "@/firestore/watch-query";
import { logError } from "@/log";
import { sendPush } from "@/notifications/expo";
import { notificationDeadline } from "@/notifications/pager-notification";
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
  let devices = new Map<string, Device>();
  let nextBatchAt = 0;

  function decodeDevice(doc: QueryDocumentSnapshot) {
    return deviceSchema.safeParse(doc.data()).data ?? null;
  }

  const approved = db.collection("users").where("approved", "==", true);
  const unsubscribe = watchQuery("users", approved, (docs) => {
    const next = new Map<string, Device>();
    for (const doc of docs) {
      const device = decodedDevices.getOrInsertComputed(doc, decodeDevice);
      if (device) next.set(doc.id, device);
    }
    devices = next;
    loaded.resolve();
  });

  async function deliver(alert: PushNotification) {
    await loaded.promise;
    if (Date.now() >= alert.expiresAt) return;

    // A queued alert must not pick up new subscribers or replacement tokens.
    const recipients = [...devices].filter(([, device]) =>
      subscribed(device, alert),
    );
    if (!recipients.length) return;

    let latest: PushSession | undefined;
    // Give Android time to display the first card before later revisions.
    if (alert.kind === PushKind.PAGER && alert.session.revision > 1) {
      await Bun.sleep(2000);
      if (Date.now() >= alert.expiresAt) return;
      const ref = db.collection("pushSessions").doc(alert.eventId);
      const stored = (await ref.get()).data() as PushSession | undefined;
      if (!stored) return;
      // Another session can start before this one's first visible alert.
      if (stored.id === alert.session.id) {
        latest = stored;
        const expiresAt = notificationDeadline(stored.start);
        if (expiresAt < alert.expiresAt) alert = { ...alert, expiresAt };
      }
    }

    const requests = [];
    for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
      const at = Math.max(Date.now(), nextBatchAt);
      if (at >= alert.expiresAt) break;
      nextBatchAt = at + BATCH_INTERVAL_MS;
      await Bun.sleep(at - Date.now());
      if (Date.now() >= alert.expiresAt) break;

      const batch: Device[] = [];
      for (const [id, previous] of recipients.slice(i, i + BATCH_SIZE)) {
        const current = devices.get(id);
        if (
          current?.expoPushToken === previous.expoPushToken &&
          subscribed(current, alert)
        )
          batch.push(current);
      }
      if (!batch.length) continue;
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
      return devices.values().some((device) => device.maintainer);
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
