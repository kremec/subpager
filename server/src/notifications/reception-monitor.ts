import {
  FieldValue,
  Timestamp,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";

import { createErrorReporter, errorMessage } from "@/log";
import type { PushSender } from "@/notifications/push-sender";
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
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private reportError = createErrorReporter("Reception monitoring");

  constructor(
    private db: Firestore,
    private pushes: PushSender,
    private receiverId: string,
  ) {}

  start(getStatus: () => RadioState | undefined) {
    const tick = () => {
      if (!this.running) this.running = this.runCheck(getStatus);
    };
    this.timer = setInterval(tick, 60_000);
    tick();
  }

  stop() {
    clearInterval(this.timer);
    return this.running;
  }

  private async runCheck(getStatus: () => RadioState | undefined) {
    try {
      await this.check(getStatus());
      this.reportError(null);
    } catch (error) {
      this.reportError(errorMessage(error));
    } finally {
      this.running = undefined;
    }
  }

  private async check(radio?: RadioState) {
    const { db, pushes, receiverId } = this;
    const now = Date.now();
    const health = db.collection("receiverHealth");
    const cutoff = Timestamp.fromMillis(now - OFFLINE_AFTER_MS);
    const notifications = await db.runTransaction(async (tx) => {
      const pending = new Map<string, keyof typeof alerts>();
      // Read and mark stale receivers in one transaction so only one peer alerts.
      const stale = await tx.get(health.where("lastSeen", "<=", cutoff));
      if (radio) {
        const alert = await this.heartbeat(tx, radio, now);
        if (alert) pending.set(receiverId, alert);
      }

      if (!pushes.roster.hasMaintainers) return pending;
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

  private async heartbeat(tx: Transaction, radio: RadioState, now: number) {
    const ref = this.db.collection("receiverHealth").doc(this.receiverId);
    const previous = await tx.get(ref);
    const notified = previous.get("notified");
    const lastSeen = FieldValue.serverTimestamp();

    // Silence between calls is normal. Check audio, not pager traffic.
    const healthy =
      radio.state === RadioStatus.RUNNING &&
      radio.lastAudioAt !== null &&
      now - Date.parse(radio.lastAudioAt) < AUDIO_STALE_MS;

    // Keep an outstanding outage until we can deliver its recovery alert.
    if (notified && (!healthy || !this.pushes.roster.isConnected)) {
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
      now - outageSince >= AUDIO_ALERT_AFTER_MS &&
      this.pushes.roster.hasMaintainers;
    tx.set(ref, {
      lastSeen,
      outageSince,
      notified: notify ? "audio" : false,
      error: radio.error,
    });
    if (notify) return "audio" as const;
  }
}
