import type { Region } from "../../../shared/event-filters";
import type { PushSession } from "./pager-notification";
import {
  FieldValue,
  type Firestore,
  type Timestamp,
  type Transaction,
} from "firebase-admin/firestore";
import { expoResults, type ExpoResult } from "./expo";
import { createErrorReporter } from "../log";
import type { FirestoreUsers } from "../users";

type Phase = "pending" | "receipt";

export interface PushRecipient {
  deviceId: string;
  expoPushToken: string;
  tokenUpdatedAt: Timestamp;
  state: Phase | "sent" | "failed" | "expired";
  nextAttempt: number;
  attempts: number;
  ticketId?: string;
  receiptExpiresAt?: number;
  lastError?: string;
}

export interface PushJob {
  active: boolean;
  eventId?: string;
  kind?: "downtime";
  title: string;
  body: string;
  pagerSessionId?: string;
  pagerRevision?: number;
  region?: Region;
  rowRegions?: Region[];
  expiresAt: number;
  nextAttempt: number;
  attempts: number;
  leaseUntil: number;
  recipients: PushRecipient[];
  lastError?: string;
}

export function queuePushJobs(
  db: Firestore,
  tx: Transaction,
  notification: Omit<PushJob, "active" | "attempts" | "leaseUntil">,
) {
  const { recipients } = notification;
  const jobs = db.collection("pushJobs");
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

export interface ClaimedPush extends PushJob {
  id: string;
  session?: PushSession;
  disableTokens: PushRecipient[];
}

const permanentErrors = [
  "DeviceNotRegistered",
  "MessageTooBig",
  "InvalidCredentials",
  "MismatchSenderId",
];

function deadline(job: PushJob, recipient: PushRecipient) {
  return recipient.state === "receipt"
    ? recipient.receiptExpiresAt!
    : job.expiresAt;
}

function retry(job: PushJob, recipient: PushRecipient, error: string) {
  const now = Date.now();
  const expires = deadline(job, recipient);
  recipient.lastError = error;
  if (expires <= now) {
    recipient.state = "expired";
    return;
  }
  // An accepted push can wait for its receipt. A new alert needs seconds.
  const step = recipient.state === "receipt" ? 60_000 : 1000;
  const delay = step * Math.min(60, 2 ** (recipient.attempts - 1));
  recipient.nextAttempt = Math.min(now + delay, expires);
}

function applyResult(
  job: ClaimedPush,
  recipient: PushRecipient,
  result?: ExpoResult,
) {
  if (result?.status === "error") {
    const error = result.details?.error ?? "Expo notification error";
    if (!permanentErrors.includes(error)) {
      recipient.state = "pending";
      return retry(job, recipient, error);
    }
    recipient.state = "failed";
    recipient.lastError = error;
    if (error === "DeviceNotRegistered") job.disableTokens.push(recipient);
    return;
  }
  if (result?.status !== "ok")
    return retry(job, recipient, "Expo result not available");
  if (recipient.state === "receipt") {
    recipient.state = "sent";
    delete recipient.lastError;
    return;
  }
  if (typeof result.id !== "string" || !result.id.trim())
    return retry(job, recipient, "Expo ticket not available");

  const now = Date.now();
  recipient.state = "receipt";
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

  next(jobs: (PushJob & { id: string })[]) {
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

    const job = await this.claim(id);
    if (!job) return;
    await this.deliver(job, "pending");
    await this.deliver(job, "receipt");
    this.pending = job;
    await this.flush();
  }

  private async claim(id: string): Promise<ClaimedPush | undefined> {
    const ref = this.db.collection("pushJobs").doc(id);
    return this.db.runTransaction(async (tx) => {
      const job = (await tx.get(ref)).data() as PushJob | undefined;
      const now = Date.now();
      if (!job?.active || job.nextAttempt > now || job.leaseUntil > now) return;

      // A retry can use newer rows, but never a different paging session.
      let session: PushSession | undefined;
      if (
        job.pagerSessionId &&
        job.eventId &&
        job.recipients.some((recipient) => recipient.state === "pending")
      ) {
        const ref = this.db.collection("pushSessions").doc(job.eventId);
        const latest = (await tx.get(ref)).data() as PushSession | undefined;
        if (latest?.id === job.pagerSessionId) session = latest;
      }
      const lease = { attempts: job.attempts + 1, leaseUntil: now + 30_000 };
      tx.update(ref, lease);
      return { ...job, ...lease, id, session, disableTokens: [] };
    });
  }

  private dueRecipients(job: ClaimedPush, phase: Phase) {
    const now = Date.now();
    const due: PushRecipient[] = [];
    for (const recipient of job.recipients) {
      if (recipient.state !== phase) continue;
      if (deadline(job, recipient) <= now) {
        recipient.state = "expired";
        continue;
      }
      if (recipient.nextAttempt > now) continue;
      recipient.attempts++;
      if (phase === "pending" && !this.users.authorized(recipient, job)) {
        recipient.state = "failed";
        recipient.lastError =
          "Device approval, token or notification preference changed";
        continue;
      }
      due.push(recipient);
    }
    return due;
  }

  private async deliver(job: ClaimedPush, phase: Phase) {
    const due = this.dueRecipients(job, phase);
    if (!due.length) return;
    const now = Date.now();

    let results;
    try {
      if (job.leaseUntil - now < 10_000)
        throw new Error("Push lease is too close to expiry");
      if (phase === "pending") this.nextSendAt = now + 167;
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
    const { recipients, disableTokens } = job;
    const active = recipients.filter(
      (r) => r.state === "pending" || r.state === "receipt",
    );
    const lastError = recipients.find((r) => r.lastError)?.lastError;
    await this.db.runTransaction(async (tx) => {
      const ref = this.db.collection("pushJobs").doc(job.id);
      const current = await tx.get(ref);
      if (!current.get("active") || current.get("attempts") !== job.attempts)
        return;

      const refs = disableTokens.map((r) =>
        this.db.collection("users").doc(r.deviceId),
      );
      const devices = refs.length ? await tx.getAll(...refs) : [];
      if (recipients.every((r) => r.state === "sent")) tx.delete(ref);
      else
        tx.update(ref, {
          active: active.length > 0,
          nextAttempt: active.length
            ? Math.min(...active.map((r) => r.nextAttempt))
            : 0,
          recipients,
          leaseUntil: 0,
          lastError: lastError ?? FieldValue.delete(),
        });
      for (const [index, recipient] of disableTokens.entries()) {
        const device = devices[index]!;
        if (
          device.get("expoPushToken") === recipient.expoPushToken &&
          device.updateTime?.isEqual(recipient.tokenUpdatedAt)
        )
          tx.update(refs[index]!, { expoPushToken: FieldValue.delete() });
      }
    });
    this.pending = undefined;
    this.report(lastError ?? null);
  }
}
