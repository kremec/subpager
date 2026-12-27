import {
  FieldValue,
  Timestamp,
  type Firestore,
  type Transaction,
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
        const alert = await heartbeat(tx, lastAudioAt(), now);
        if (alert) pending.set(receiverId, alert);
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

  async function heartbeat(tx: Transaction, audioAt: number, now: number) {
    const ref = health.doc(receiverId);
    const previous = await tx.get(ref);
    const notified = previous.get("notified");
    const lastSeen = FieldValue.serverTimestamp();

    // Silence between calls is normal. Check audio, not pager traffic.
    const healthy = now - audioAt < AUDIO_STALE_MS;

    // Keep an outstanding outage until we can deliver its recovery alert.
    if (notified && (!healthy || !pushes.isConnected)) {
      tx.update(ref, { lastSeen });
      return;
    }
    if (healthy) {
      tx.set(ref, { lastSeen, notified: false });
      if (notified) return "recovered" as const;
      return;
    }

    const outageSince: number = previous.get("outageSince") ?? now;
    const notify =
      now - outageSince >= AUDIO_ALERT_AFTER_MS && pushes.hasMaintainers;
    tx.set(ref, {
      lastSeen,
      outageSince,
      notified: notify ? "audio" : false,
    });
    if (notify) return "audio" as const;
  }

  const timer = schedule("Reception monitoring", () => ({ at }), check);
  timer.wake();
  return timer.stop;
}
