import { sendPush } from "@/notifications/expo";
import { logError } from "@/log";
import type { PushSession } from "@/types/notifications/push-session";
import { watchQuery } from "@/firestore/watch-query";
import { showsContent } from "@shared/event-filters";
import { deviceSchema, type Device } from "@/types/notifications/device";
import type { Firestore } from "firebase-admin/firestore";
import {
  PushKind,
  type PushNotification,
} from "@/types/notifications/push-notification";

type Roster = Map<string, Device>;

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
  private roster?: Roster;
  private waiting?: PromiseWithResolvers<Roster>;
  private unsubscribe?: () => void;

  constructor(private db: Firestore) {}

  start() {
    this.unsubscribe = watchQuery(
      "users",
      this.db.collection("users").where("approved", "==", true),
      (docs) => {
        const roster: Roster = new Map();
        for (const doc of docs ?? []) {
          const { data } = deviceSchema.safeParse(doc.data());
          if (data) roster.set(doc.id, data);
        }
        this.roster = docs && roster;
        if (this.roster) this.waiting?.resolve(this.roster);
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
    this.roster = undefined;
  }

  get isConnected() {
    return !!this.roster;
  }

  private async ready() {
    if (this.roster) return this.roster;
    if (!this.unsubscribe) throw new Error("User registry stopped");
    this.waiting ??= Promise.withResolvers<Roster>();
    return this.waiting.promise;
  }

  get hasMaintainers() {
    return this.roster?.values().some((device) => device.maintainer);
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
        const current = this.roster?.get(id);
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
