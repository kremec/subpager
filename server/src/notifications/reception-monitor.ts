import {
  FieldValue,
  Filter,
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

// A healthy receiver reports its offline peer, not its own region.
const receiverNames = new Map([
  ["main", "Ljubljana"],
  ["subpager-pi1", "Postojna"],
]);

const alerts = {
  offline: {
    title: "Receiver offline",
    body: "No heartbeat for 5 minutes. Check power, internet and the receiver process.",
  },
  audio: {
    title: "Radio audio down",
    body: "No radio audio for at least 2 minutes. The receiver is retrying automatically. Check the USB receiver.",
  },
  recovered: {
    title: "Reception restored",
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
    const firstCheck = at === 0;
    at = now + 60_000;
    // The roster can arrive during the first check. After that, a sync-only
    // receiver has no heartbeat to write and nobody to alert without maintainers.
    if (!firstCheck && !lastAudioAt && !pushes.hasMaintainers) return;

    const cutoff = Timestamp.fromMillis(now - OFFLINE_AFTER_MS);
    const notifications = await db.runTransaction(async (tx) => {
      const pending = new Map<string, keyof typeof alerts>();
      // Include this radio so the usual empty peer check costs no extra read.
      const stale = Filter.where("lastSeen", "<=", cutoff);
      const query = lastAudioAt
        ? Filter.or(stale, Filter.where("receiverId", "==", receiverId))
        : stale;
      const { docs } = await tx.get(health.where(query));
      if (lastAudioAt) {
        const audioAt = lastAudioAt();
        const ref = health.doc(receiverId);
        // Older heartbeats don't have a receiverId yet.
        const previous =
          docs.find((doc) => doc.id === receiverId) ?? (await tx.get(ref));
        const notified = previous.get("notified");
        const heartbeat = {
          receiverId,
          lastSeen: FieldValue.serverTimestamp(),
        };

        // Quiet pager traffic is normal. Check audio instead.
        const healthy = now - audioAt < AUDIO_STALE_MS;
        if (notified && !(healthy && pushes.hasMaintainers)) {
          // Keep the outage until someone can be told about the recovery.
          tx.update(ref, heartbeat);
        } else if (healthy) {
          tx.set(ref, { ...heartbeat, notified: false });
          if (notified) pending.set(receiverId, "recovered");
        } else {
          const outageSince: number = previous.get("outageSince") ?? now;
          const notify =
            now - outageSince >= AUDIO_ALERT_AFTER_MS && pushes.hasMaintainers;
          tx.set(ref, {
            ...heartbeat,
            outageSince,
            notified: notify ? "audio" : false,
          });
          if (notify) pending.set(receiverId, "audio");
        }
      }

      if (!pushes.hasMaintainers) return pending;
      for (const peer of docs) {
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
        title: `${receiverNames.get(id) ?? id} — ${title}`,
        body,
        // The Pi can sync its clock during the first Firestore transaction.
        expiresAt: Date.now() + ALERT_TTL_MS,
      });
    }
  }

  const timer = schedule("Reception monitoring", () => ({ at }), check);
  timer.wake();
  return timer.stop;
}
