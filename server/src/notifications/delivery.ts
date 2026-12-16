import { JobQueue, type QueuedJob } from "@/types/job-queue";
import type { Firestore } from "firebase-admin/firestore";
import type { PushJob, ClaimedPush } from "@/types/notifications/push-job";
import {
  PushState,
  type PushPhase,
  type PushRecipient,
} from "@/types/notifications/push-recipient";
import { ExpoStatus, type ExpoResult } from "@/types/notifications/expo-result";
import { expoResults } from "@/notifications/expo";
import { claimPush, savePush } from "@/notifications/queue";
import { createErrorReporter } from "@/log";
import type { FirestoreUsers } from "@/firestore/users";

const permanentErrors = [
  "DeviceNotRegistered",
  "MessageTooBig",
  "InvalidCredentials",
  "MismatchSenderId",
];

function deadline(job: PushJob, recipient: PushRecipient) {
  return recipient.state === PushState.RECEIPT
    ? recipient.receiptExpiresAt!
    : job.expiresAt;
}

function retry(job: PushJob, recipient: PushRecipient, error: string) {
  const now = Date.now();
  const expires = deadline(job, recipient);
  recipient.lastError = error;
  if (expires <= now) {
    recipient.state = PushState.EXPIRED;
    return;
  }
  // An accepted push can wait for its receipt. A new alert needs seconds.
  const step = recipient.state === PushState.RECEIPT ? 60_000 : 1000;
  const delay = step * Math.min(60, 2 ** (recipient.attempts - 1));
  recipient.nextAttempt = Math.min(now + delay, expires);
}

function applyResult(
  job: ClaimedPush,
  recipient: PushRecipient,
  result?: ExpoResult,
) {
  if (result?.status === ExpoStatus.ERROR) {
    const error = result.details?.error ?? "Expo notification error";
    if (!permanentErrors.includes(error)) {
      recipient.state = PushState.PENDING;
      return retry(job, recipient, error);
    }
    recipient.state = PushState.FAILED;
    recipient.lastError = error;
    if (error === "DeviceNotRegistered") job.disableTokens.push(recipient);
    return;
  }
  if (result?.status !== ExpoStatus.OK)
    return retry(job, recipient, "Expo result not available");
  if (recipient.state === PushState.RECEIPT) {
    recipient.state = PushState.SENT;
    delete recipient.lastError;
    return;
  }
  if (typeof result.id !== "string" || !result.id.trim())
    return retry(job, recipient, "Expo ticket not available");

  const now = Date.now();
  recipient.state = PushState.RECEIPT;
  recipient.ticketId = result.id;
  recipient.nextAttempt = now + 15 * 60_000;
  recipient.receiptExpiresAt = now + 24 * 3_600_000;
  delete recipient.lastError;
}

export class PushDelivery {
  private pending?: ClaimedPush;
  private report = createErrorReporter("Push delivery");
  private nextSendAt = 0;

  constructor(
    private db: Firestore,
    private users: FirestoreUsers,
    private accessToken?: string,
  ) {}

  next(jobs: QueuedJob<PushJob>[]) {
    let next;
    for (const job of jobs) {
      const at = Math.max(job.leaseUntil, job.nextAttempt);
      if (!next || at < next.at) next = { id: job.id, at };
    }
    return next;
  }

  async run(id: string) {
    // Persist accepted tickets before making another request.
    await this.flush();
    await this.users.ready();
    if (this.nextSendAt > Date.now())
      await Bun.sleep(this.nextSendAt - Date.now());

    const job = await claimPush(this.db.collection(JobQueue.PUSH).doc(id));
    if (!job) return;
    await this.deliver(job, PushState.PENDING);
    await this.deliver(job, PushState.RECEIPT);
    this.pending = job;
    await this.flush();
  }

  private dueRecipients(job: ClaimedPush, phase: PushPhase) {
    const now = Date.now();
    const due: PushRecipient[] = [];
    for (const recipient of job.recipients) {
      if (recipient.state !== phase) continue;
      if (deadline(job, recipient) <= now) {
        recipient.state = PushState.EXPIRED;
        continue;
      }
      if (recipient.nextAttempt > now) continue;
      recipient.attempts++;
      if (
        phase === PushState.PENDING &&
        !this.users.authorized(recipient, job)
      ) {
        recipient.state = PushState.FAILED;
        recipient.lastError =
          "Device approval, token or notification preference changed";
        continue;
      }
      due.push(recipient);
    }
    return due;
  }

  private async deliver(job: ClaimedPush, phase: PushPhase) {
    const due = this.dueRecipients(job, phase);
    if (!due.length) return;
    const now = Date.now();

    let results;
    try {
      if (job.leaseUntil - now < 10_000)
        throw new Error("Push lease is too close to expiry");
      if (phase === PushState.PENDING) this.nextSendAt = now + 167;
      results = await expoResults(
        job,
        due,
        phase,
        this.users,
        this.accessToken,
      );
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Expo request failed";
      for (const recipient of due) retry(job, recipient, reason);
      return;
    }

    for (const [index, recipient] of due.entries())
      applyResult(job, recipient, results[index]);
  }

  private async flush() {
    const job = this.pending;
    if (!job) return;
    const lastError = await savePush(job);
    this.pending = undefined;
    this.report(lastError ?? null);
  }
}
