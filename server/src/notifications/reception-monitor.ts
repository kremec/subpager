import {
  FieldValue,
  Timestamp,
  type Firestore,
} from "firebase-admin/firestore";

import type { PushSender } from "@/notifications/push-sender";
import { schedule } from "@/schedule";
import { PushKind } from "@/types/notifications/push-notification";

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

export function startReceptionMonitor(
  db: Firestore,
  pushes: PushSender,
  receiverId: string,
  lastAudioAt?: () => number,
) {
  const health = db.collection("receiverHealth");
  let at = 0;

  async function check() {
    const now = Date.now();
    at = now + 60_000;
    const cutoff = Timestamp.fromMillis(now - OFFLINE_AFTER_MS);
    const notifications = await db.runTransaction(async (tx) => {
      const pending = new Map<string, keyof typeof alerts>();
      // Read and mark stale receivers in one transaction so only one peer alerts.
      const stale = await tx.get(health.where("lastSeen", "<=", cutoff));
      if (lastAudioAt) {
        const audioAt = lastAudioAt();
        const ref = health.doc(receiverId);
        const previous = await tx.get(ref);
        const notified = previous.get("notified");
        const lastSeen = FieldValue.serverTimestamp();

        // Quiet pager traffic is normal. Check audio instead.
        const healthy = now - audioAt < AUDIO_STALE_MS;
        if (notified && !(healthy && pushes.hasMaintainers)) {
          // Keep the outage until someone can be told about the recovery.
          tx.update(ref, { lastSeen });
        } else if (healthy) {
          tx.set(ref, { lastSeen, notified: false });
          if (notified) pending.set(receiverId, "recovered");
        } else {
          const outageSince: number = previous.get("outageSince") ?? now;
          const notify =
            now - outageSince >= AUDIO_ALERT_AFTER_MS && pushes.hasMaintainers;
          tx.set(ref, {
            lastSeen,
            outageSince,
            notified: notify ? "audio" : false,
          });
          if (notify) pending.set(receiverId, "audio");
        }
      }

      if (!pushes.hasMaintainers) return pending;
      for (const peer of stale.docs) {
        if (lastAudioAt && peer.id === receiverId) continue;
        if (peer.get("notified") === "offline") continue;
        tx.update(peer.ref, { notified: "offline" });
        pending.set(peer.id, "offline");
      }
      return pending;
    });
    for (const [id, cause] of notifications) {
      const { title, body } = alerts[cause];
      pushes.send({
        kind: PushKind.DOWNTIME,
        title: `${title}: ${id}`,
        body,
        expiresAt: now + ALERT_TTL_MS,
      });
    }
  }

  const timer = schedule("Reception monitoring", () => ({ at }), check);
  timer.wake();
  return timer.stop;
}
