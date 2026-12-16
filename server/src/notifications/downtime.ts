import {
  FieldValue,
  Timestamp,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import {
  PushKind,
  type PushNotification,
} from "@/types/notifications/push-notification";

import { RadioStatus, type RadioState } from "@/types/radio/radio-state";
import {
  HealthAlert,
  type ReceptionHealth,
} from "@/types/notifications/reception-health";
import type { FirestoreUsers } from "@/firestore/users";

const OFFLINE_AFTER_MS = 5 * 60_000;
const AUDIO_ALERT_AFTER_MS = 2 * 60_000;
const AUDIO_STALE_MS = 30_000;
const ALERT_TTL_MS = 5 * 60_000;

const alerts = {
  [HealthAlert.OFFLINE]: {
    title: "Subpager receiver offline",
    body: "No heartbeat for 5 minutes. Check power, internet and the receiver process.",
  },
  [HealthAlert.AUDIO]: {
    title: "Subpager reception is down",
    body: "No radio audio for at least 2 minutes. The receiver is retrying automatically. Check the USB receiver.",
  },
  [HealthAlert.RECOVERED]: {
    title: "Subpager reception restored",
    body: "The receiver is online and radio audio has resumed.",
  },
};

export class ReceptionMonitor {
  constructor(
    private db: Firestore,
    private users: FirestoreUsers,
    private receiverId: string,
  ) {}

  async check(radio?: RadioState) {
    const now = Date.now();
    const health = this.db.collection("receiverHealth");
    const cutoff = Timestamp.fromMillis(now - OFFLINE_AFTER_MS);
    const notifications = await this.db.runTransaction(async (tx) => {
      const pending: PushNotification[] = [];
      // Read and mark stale receivers in the same transaction so only one peer alerts.
      const stale = await tx.get(health.where("lastSeen", "<=", cutoff));
      if (radio) {
        const cause = await this.heartbeat(tx, radio, now);
        if (cause) pending.push(this.alert(this.receiverId, now, cause));
      }
      if (!this.users.hasMaintainers) return pending;
      for (const peer of stale.docs) {
        if (radio && peer.id === this.receiverId) continue;
        if (peer.get("notified") === HealthAlert.OFFLINE) continue;
        const outageSince = (peer.get("lastSeen") as Timestamp).toMillis();
        tx.update(peer.ref, { outageSince, notified: HealthAlert.OFFLINE });
        pending.push(this.alert(peer.id, now, HealthAlert.OFFLINE));
      }
      return pending;
    });
    for (const alert of notifications) this.users.send(alert);
  }

  private async heartbeat(tx: Transaction, radio: RadioState, now: number) {
    const ref = this.db.collection("receiverHealth").doc(this.receiverId);
    const previous = (await tx.get(ref)).data() as ReceptionHealth | undefined;
    const lastSeen = FieldValue.serverTimestamp();
    // Silence between calls is normal. Check incoming audio, not pager traffic.
    const healthy =
      radio.state === RadioStatus.RUNNING &&
      radio.lastAudioAt !== null &&
      now - Date.parse(radio.lastAudioAt) < AUDIO_STALE_MS;
    // Keep an outstanding recovery until we have a current maintainer roster.
    if (previous?.notified && (!healthy || !this.users.isConnected)) {
      tx.update(ref, { lastSeen });
      return;
    }
    if (healthy) {
      tx.set(ref, { lastSeen, outageSince: null, notified: false });
      if (previous?.notified) return HealthAlert.RECOVERED;
      return;
    }
    const outageSince = previous?.outageSince ?? now;
    const alert =
      now - outageSince >= AUDIO_ALERT_AFTER_MS && this.users.hasMaintainers;
    tx.set(ref, {
      lastSeen,
      outageSince,
      notified: alert ? HealthAlert.AUDIO : false,
      error: radio.error,
    });
    if (alert) return HealthAlert.AUDIO;
  }

  private alert(id: string, now: number, cause: HealthAlert): PushNotification {
    const { title, body } = alerts[cause];
    return {
      kind: PushKind.DOWNTIME,
      title: `${title}: ${id}`,
      body,
      expiresAt: now + ALERT_TTL_MS,
    };
  }
}
