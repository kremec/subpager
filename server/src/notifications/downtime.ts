import {
  FieldValue,
  Timestamp,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import { queuePushJobs } from "./delivery";
import type { RadioState } from "../radio";
import { FirestoreUsers } from "../users";

interface ReceptionHealth {
  outageSince: number | null;
  notified: false | "audio" | "offline";
  pushJobIds: string[];
}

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
  private running?: Promise<void>;

  constructor(
    private db: Firestore,
    private users: FirestoreUsers,
    private receiverId = "main",
  ) {}

  check(radio?: RadioState, now = Date.now()): Promise<void> {
    this.running ??= this.update(radio, now).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async update(radio: RadioState | undefined, now: number) {
    const health = this.db.collection("receiverHealth");
    const cutoff = Timestamp.fromMillis(now - 300_000);
    await this.db.runTransaction(async (tx) => {
      // Read and mark stale receivers in the same transaction so only one peer alerts.
      const stale = await tx.get(health.where("lastSeen", "<=", cutoff));
      if (radio) await this.heartbeat(tx, radio, now);
      for (const peer of stale.docs) {
        if (
          (radio && peer.id === this.receiverId) ||
          peer.get("notified") === "offline"
        )
          continue;
        const outageSince = (peer.get("lastSeen") as Timestamp).toMillis();
        const pushJobIds = this.alert(tx, peer.id, outageSince, now, "offline");
        if (pushJobIds.length)
          tx.update(peer.ref, { outageSince, notified: "offline", pushJobIds });
      }
    });
  }

  private async heartbeat(tx: Transaction, radio: RadioState, now: number) {
    const ref = this.db.collection("receiverHealth").doc(this.receiverId);
    const previous = (await tx.get(ref)).data() as ReceptionHealth | undefined;
    const lastSeen = FieldValue.serverTimestamp();
    // Silence between calls is normal. Check incoming audio, not pager traffic.
    const healthy =
      radio.state === "running" &&
      radio.lastAudioAt !== null &&
      now - Date.parse(radio.lastAudioAt) < 30_000;
    // Keep an outstanding recovery until we have a current maintainer roster.
    if (previous?.notified && (!healthy || !this.users.isConnected)) {
      tx.update(ref, { lastSeen });
      return;
    }
    if (healthy) {
      const ids = previous?.pushJobIds ?? [];
      if (ids.length) {
        const jobs = await tx.getAll(
          ...ids.map((id) => this.db.collection("pushJobs").doc(id)),
        );
        // Expire unsent alerts; accepted Expo tickets still retain their receipts.
        for (const job of jobs)
          if (job.exists) tx.update(job.ref, { expiresAt: now });
      }
      if (previous?.notified && previous.outageSince !== null)
        this.alert(tx, this.receiverId, previous.outageSince, now, "recovered");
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
      now - outageSince < 120_000
        ? []
        : this.alert(tx, this.receiverId, outageSince, now, "audio");
    tx.set(ref, {
      lastSeen,
      outageSince,
      notified: pushJobIds.length ? "audio" : false,
      pushJobIds,
      error: radio.error,
    });
  }

  private alert(
    tx: Transaction,
    id: string,
    since: number,
    now: number,
    cause: keyof typeof alerts,
  ) {
    if (!this.users.isConnected) return [];
    const { title, body } = alerts[cause];
    const state = cause === "recovered" ? "up" : "down";
    const outage = id === "main" ? String(since) : `${id}-${since}`;
    return queuePushJobs(
      this.db,
      tx,
      {
        kind: "downtime",
        title: `${title}: ${id}`,
        body,
        recipients: this.users.recipients("downtime", "", now),
        expiresAt: now + 300_000,
        nextAttempt: now,
      },
      `reception-${state}-${outage}`,
    );
  }
}
