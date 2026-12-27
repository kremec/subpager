import type {
  Firestore,
  QueryDocumentSnapshot,
} from "firebase-admin/firestore";

import { watchQuery } from "@/firestore/watch-query";
import { deviceSchema, type Device } from "@/types/notifications/device";

type DeviceSnapshot = ReadonlyMap<string, Device>;

function approvedDevices(docs: QueryDocumentSnapshot[]) {
  const devices = new Map<string, Device>();
  for (const doc of docs) {
    const { data } = deviceSchema.safeParse(doc.data());
    if (data) devices.set(doc.id, data);
  }
  return devices;
}

// Share one approval and preference snapshot across pager and health alerts.
export class DeviceRoster {
  private devices?: DeviceSnapshot;
  private waiting?: PromiseWithResolvers<DeviceSnapshot>;
  private unsubscribe?: () => void;

  start(db: Firestore) {
    const approved = db.collection("users").where("approved", "==", true);
    this.unsubscribe = watchQuery("users", approved, (docs) => {
      this.devices = docs && approvedDevices(docs);
      if (this.devices) this.waiting?.resolve(this.devices);
      else this.waiting?.reject(new Error("User listener disconnected"));
      this.waiting = undefined;
    });
  }

  stopListening() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.waiting?.reject(new Error("User registry stopped"));
    this.waiting = undefined;
  }

  clear() {
    this.devices = undefined;
  }

  async ready() {
    if (this.devices) return this.devices;
    if (!this.unsubscribe) throw new Error("User registry stopped");
    this.waiting ??= Promise.withResolvers<DeviceSnapshot>();
    return this.waiting.promise;
  }

  get(id: string) {
    return this.devices?.get(id);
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
}
