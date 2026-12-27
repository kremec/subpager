import type { Firestore } from "firebase-admin/firestore";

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

// Expo's limit per request.
const BATCH_SIZE = 100;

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
  let devices: Device[] | undefined;
  let waiting: PromiseWithResolvers<void> | undefined;
  let stopped = false;

  const approved = db.collection("users").where("approved", "==", true);
  const unsubscribe = watchQuery("users", approved, (docs) => {
    devices = docs?.flatMap(
      (doc) => deviceSchema.safeParse(doc.data()).data ?? [],
    );
    if (devices) waiting?.resolve();
    else waiting?.reject(new Error("User listener disconnected"));
    waiting = undefined;
  });

  async function ready() {
    if (devices) return;
    waiting ??= Promise.withResolvers();
    await waiting.promise;
  }

  async function deliver(alert: PushNotification) {
    await ready();
    let latest: PushSession | undefined;
    // Revision 1 opens the Android card. Delay only updates to that card.
    if (alert.kind === PushKind.PAGER && alert.session.revision > 1) {
      await Bun.sleep(2000);
      const ref = db.collection("pushSessions").doc(alert.eventId);
      latest = (await ref.get()).data() as PushSession | undefined;
      if (latest?.id !== alert.session.id) return;
    }

    // Read the roster last. Users can revoke access or opt out while we wait.
    const recipients =
      devices?.filter((device) => subscribed(device, alert)) ?? [];
    const requests = [];
    for (let i = 0; i < recipients.length; i += BATCH_SIZE)
      requests.push(
        sendPush(alert, recipients.slice(i, i + BATCH_SIZE), latest).catch(
          (error) => logError("Expo: " + error.message),
        ),
      );
    await Promise.all(requests);
  }

  return {
    get isConnected() {
      return !!devices;
    },
    get hasMaintainers() {
      return devices?.some((device) => device.maintainer);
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
      await Promise.all(sending);
    },
  };
}
