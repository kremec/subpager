import {
  FieldValue,
  Timestamp,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import { expirePushJobs, queuePushJobs } from "@/notifications/queue";
import { RadioStatus, type RadioState } from "@/types/radio/radio-state";
import {
  HealthAlert,
  type ReceptionHealth,
} from "@/types/notifications/reception-health";
import type { FirestoreUsers } from "@/firestore/users";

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
    const cutoff = Timestamp.fromMillis(now - 300_000);
    await this.db.runTransaction(async (tx) => {
      // Read and mark stale receivers in the same transaction so only one peer alerts.
      const stale = await tx.get(health.where("lastSeen", "<=", cutoff));
      if (radio) await this.heartbeat(tx, radio, now);
      for (const peer of stale.docs) {
        if (radio && peer.id === this.receiverId) continue;
        if (peer.get("notified") === HealthAlert.OFFLINE) continue;
        const outageSince = (peer.get("lastSeen") as Timestamp).toMillis();
        const pushJobIds = this.alert(tx, peer.id, now, HealthAlert.OFFLINE);
        if (pushJobIds.length)
          tx.update(peer.ref, {
            outageSince,
            notified: HealthAlert.OFFLINE,
            pushJobIds,
          });
      }
    });
  }

  private async heartbeat(tx: Transaction, radio: RadioState, now: number) {
    const ref = this.db.collection("receiverHealth").doc(this.receiverId);
    const previous = (await tx.get(ref)).data() as ReceptionHealth | undefined;
    const lastSeen = FieldValue.serverTimestamp();
    // Silence between calls is normal. Check incoming audio, not pager traffic.
    const healthy =
      radio.state === RadioStatus.RUNNING &&
      radio.lastAudioAt !== null &&
      now - Date.parse(radio.lastAudioAt) < 30_000;
    // Keep an outstanding recovery until we have a current maintainer roster.
    if (previous?.notified && (!healthy || !this.users.isConnected)) {
      tx.update(ref, { lastSeen });
      return;
    }
    if (healthy) {
      if (previous?.notified) {
        await expirePushJobs(this.db, tx, previous.pushJobIds ?? [], now);
        this.alert(tx, this.receiverId, now, HealthAlert.RECOVERED);
      }
      tx.set(ref, {
        lastSeen,
        outageSince: null,
        notified: false,
        pushJobIds: [],
      });
      return;
    }
    const outageSince = previous?.outageSince ?? now;
    const pushJobIds =
      now - outageSince >= 120_000
        ? this.alert(tx, this.receiverId, now, HealthAlert.AUDIO)
        : [];
    tx.set(ref, {
      lastSeen,
      outageSince,
      notified: pushJobIds.length ? HealthAlert.AUDIO : false,
      pushJobIds,
      error: radio.error,
    });
  }

  private alert(tx: Transaction, id: string, now: number, cause: HealthAlert) {
    if (!this.users.isConnected) return [];
    const { title, body } = alerts[cause];
    return queuePushJobs(this.db, tx, {
      kind: "downtime",
      title: `${title}: ${id}`,
      body,
      recipients: this.users.recipients({ kind: "downtime", body }, now),
      expiresAt: now + 300_000,
      nextAttempt: now,
    });
  }
}
