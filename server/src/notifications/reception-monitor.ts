import {
  FieldValue,
  Timestamp,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";

import { createErrorReporter, errorMessage } from "@/log";
import type { PushSender } from "@/notifications/push-sender";
import { PushKind } from "@/types/notifications/push-notification";
import type { RadioState } from "@/types/radio/radio-state";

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
  getStatus: () => RadioState | undefined,
) {
  const health = db.collection("receiverHealth");
  const reportError = createErrorReporter("Reception monitoring");
  let running: Promise<void> | undefined;

  async function check() {
    const radio = getStatus();
    const now = Date.now();
    const cutoff = Timestamp.fromMillis(now - OFFLINE_AFTER_MS);
    const notifications = await db.runTransaction(async (tx) => {
      const pending = new Map<string, keyof typeof alerts>();
      // Read and mark stale receivers in one transaction so only one peer alerts.
      const stale = await tx.get(health.where("lastSeen", "<=", cutoff));
      if (radio) {
        const alert = await heartbeat(tx, radio, now);
        if (alert) pending.set(receiverId, alert);
      }

      if (!pushes.hasMaintainers) return pending;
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
      pushes.send({
        kind: PushKind.DOWNTIME,
        title: `${title}: ${id}`,
        body,
        expiresAt: now + ALERT_TTL_MS,
      });
    }
  }

  async function heartbeat(tx: Transaction, radio: RadioState, now: number) {
    const ref = health.doc(receiverId);
    const previous = await tx.get(ref);
    const notified = previous.get("notified");
    const lastSeen = FieldValue.serverTimestamp();

    // Silence between calls is normal. Check audio, not pager traffic.
    const healthy =
      radio.lastAudioAt !== null &&
      now - Date.parse(radio.lastAudioAt) < AUDIO_STALE_MS;

    // Keep an outstanding outage until we can deliver its recovery alert.
    if (notified && (!healthy || !pushes.isConnected)) {
      tx.update(ref, { lastSeen });
      return;
    }
    if (healthy) {
      tx.set(ref, { lastSeen, outageSince: null, notified: false });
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
      error: radio.error,
    });
    if (notify) return "audio" as const;
  }

  function tick() {
    if (running) return;
    running = check()
      .then(
        () => reportError(null),
        (error) => reportError(errorMessage(error)),
      )
      .finally(() => {
        running = undefined;
      });
  }

  const timer = setInterval(tick, 60_000);
  tick();
  return () => {
    clearInterval(timer);
    return running;
  };
}
