import {
  FieldValue,
  Timestamp,
  type Firestore,
} from "firebase-admin/firestore";
import type { FirestoreUsers } from "@/firestore/users";
import { PushKind } from "@/types/notifications/push-notification";
import { RadioStatus, type RadioState } from "@/types/radio/radio-state";

const OFFLINE_AFTER_MS = 5 * 60_000;
const AUDIO_ALERT_AFTER_MS = 2 * 60_000;
const AUDIO_STALE_MS = 30_000;
const ALERT_TTL_MS = 5 * 60_000;

const alerts = {
  offline: {
    title: "Subpager receiver offline",
    body: "No heartbeat for 5 minutes. Check power, internet and the receiver process.",
  },
  audio: {
    title: "Subpager reception is down",
    body: "No radio audio for at least 2 minutes. The receiver is retrying automatically. Check the USB receiver.",
  },
  recovered: {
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
    const { db, users, receiverId } = this;
    const now = Date.now();
    const health = db.collection("receiverHealth");
    const cutoff = Timestamp.fromMillis(now - OFFLINE_AFTER_MS);
    const notifications = await db.runTransaction(async (tx) => {
      const pending = new Map<string, keyof typeof alerts>();
      // Read and mark stale receivers in one transaction so only one peer alerts.
      const stale = await tx.get(health.where("lastSeen", "<=", cutoff));
      if (radio) {
        const ref = health.doc(receiverId);
        const previous = await tx.get(ref);
        const notified = previous.get("notified");
        const lastSeen = FieldValue.serverTimestamp();
        // Silence between calls is normal. Check audio, not pager traffic.
        const healthy =
          radio.state === RadioStatus.RUNNING &&
          radio.lastAudioAt !== null &&
          now - Date.parse(radio.lastAudioAt) < AUDIO_STALE_MS;
        if (notified && (!healthy || !users.isConnected)) {
          // Keep the outage until recovery and a current maintainer roster.
          tx.update(ref, { lastSeen });
        } else if (healthy) {
          tx.set(ref, { lastSeen, outageSince: null, notified: false });
          if (notified) pending.set(receiverId, "recovered");
        } else {
          const outageSince: number = previous.get("outageSince") ?? now;
          const notify =
            now - outageSince >= AUDIO_ALERT_AFTER_MS && users.hasMaintainers;
          tx.set(ref, {
            lastSeen,
            outageSince,
            notified: notify ? "audio" : false,
            error: radio.error,
          });
          if (notify) pending.set(receiverId, "audio");
        }
      }
      if (!users.hasMaintainers) return pending;
      for (const peer of stale.docs) {
        if (radio && peer.id === receiverId) continue;
        if (peer.get("notified") === "offline") continue;
        const outageSince = (peer.get("lastSeen") as Timestamp).toMillis();
        tx.update(peer.ref, { outageSince, notified: "offline" });
        pending.set(peer.id, "offline");
      }
      return pending;
    });
    for (const [id, cause] of notifications) {
      const { title, body } = alerts[cause];
      users.send({
        kind: PushKind.DOWNTIME,
        title: `${title}: ${id}`,
        body,
        expiresAt: now + ALERT_TTL_MS,
      });
    }
  }
}
