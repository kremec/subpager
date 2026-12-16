import {
  FieldValue,
  type Firestore,
  type Transaction,
  type DocumentReference,
} from "firebase-admin/firestore";
import { JobQueue } from "@/types/job-queue";
import type { PushJob, ClaimedPush } from "@/types/notifications/push-job";
import type { PushSession } from "@/types/notifications/push-session";
import { PushState } from "@/types/notifications/push-recipient";

export function queuePushJobs(
  db: Firestore,
  tx: Transaction,
  notification: Omit<PushJob, "active" | "attempts" | "leaseUntil">,
) {
  const { recipients } = notification;
  const jobs = db.collection(JobQueue.PUSH);
  const ids: string[] = [];
  for (let offset = 0; offset < recipients.length; offset += 100) {
    const ref = jobs.doc();
    tx.create(ref, {
      ...notification,
      active: true,
      attempts: 0,
      leaseUntil: 0,
      recipients: recipients.slice(offset, offset + 100),
    });
    ids.push(ref.id);
  }
  return ids;
}

export function claimPush(
  ref: DocumentReference,
): Promise<ClaimedPush | undefined> {
  const db = ref.firestore;
  return db.runTransaction(async (tx) => {
    const job = (await tx.get(ref)).data() as PushJob | undefined;
    const now = Date.now();
    if (!job?.active || job.nextAttempt > now || job.leaseUntil > now) return;

    // A retry can use newer rows, but never a different paging session.
    let session: PushSession | undefined;
    if (
      job.pagerSessionId &&
      job.eventId &&
      job.recipients.some((recipient) => recipient.state === PushState.PENDING)
    ) {
      const sessionRef = db.collection("pushSessions").doc(job.eventId);
      const latest = (await tx.get(sessionRef)).data() as
        | PushSession
        | undefined;
      if (latest?.id === job.pagerSessionId) session = latest;
    }
    const lease = { attempts: job.attempts + 1, leaseUntil: now + 30_000 };
    tx.update(ref, lease);
    return { ...job, ...lease, ref, session, disableTokens: [] };
  });
}

export async function savePush(job: ClaimedPush) {
  const { ref, recipients, disableTokens } = job;
  const db = ref.firestore;
  const active = recipients.filter(
    (r) => r.state === PushState.PENDING || r.state === PushState.RECEIPT,
  );
  const lastError = recipients.find((r) => r.lastError)?.lastError;
  await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (!current.get("active") || current.get("attempts") !== job.attempts)
      return;

    if (disableTokens.length) {
      const devices = await tx.getAll(
        ...disableTokens.map((r) => db.collection("users").doc(r.deviceId)),
      );
      for (const [i, device] of devices.entries()) {
        const recipient = disableTokens[i]!;
        if (
          device.get("expoPushToken") === recipient.expoPushToken &&
          device.updateTime?.isEqual(recipient.tokenUpdatedAt)
        )
          tx.update(device.ref, { expoPushToken: FieldValue.delete() });
      }
    }

    if (recipients.every((r) => r.state === PushState.SENT)) {
      tx.delete(ref);
      return;
    }

    tx.update(ref, {
      active: active.length > 0,
      nextAttempt: active.length
        ? Math.min(...active.map((r) => r.nextAttempt))
        : 0,
      recipients,
      leaseUntil: 0,
      lastError: lastError ?? FieldValue.delete(),
    });
  });
  return lastError;
}

// Cancel unsent outage alerts on recovery. Already accepted tickets still need receipts.
export async function expirePushJobs(
  db: Firestore,
  tx: Transaction,
  ids: string[],
  now: number,
) {
  if (!ids.length) return;
  const jobs = db.collection(JobQueue.PUSH);
  const snapshots = await tx.getAll(...ids.map((id) => jobs.doc(id)));
  for (const job of snapshots)
    if (job.exists) tx.update(job.ref, { expiresAt: now });
}
