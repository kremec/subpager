import { showsContent, type Region } from "../../../shared/message-filters";
import type { PushSession } from "./pager-notification";
import {
  FieldValue,
  type Firestore,
  type Timestamp,
  type Transaction,
} from "firebase-admin/firestore";
import { isObject } from "../radio/decoder";
import { createErrorReporter } from "../log";
import { FirestoreUsers } from "../users";

const pushStates = ["pending", "receipt", "sent", "failed", "expired"] as const;
export type PushState = (typeof pushStates)[number];

export interface PushRecipient {
  deviceId: string;
  expoPushToken: string;
  tokenUpdatedAt: Timestamp;
  state: PushState;
  nextAttempt: number;
  attempts: number;
  ticketId?: string;
  receiptExpiresAt?: number;
  lastError?: string;
}

export interface PushJob {
  active: boolean;
  state: PushState;
  messageId?: string;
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
  notification: Omit<PushJob, "active" | "state" | "attempts" | "leaseUntil">,
  idPrefix?: string,
) {
  const { recipients } = notification;
  const jobs = db.collection("pushJobs");
  const ids: string[] = [];
  for (let offset = 0; offset < recipients.length; offset += 100) {
    const ref = idPrefix ? jobs.doc(`${idPrefix}-${offset}`) : jobs.doc();
    tx.create(ref, {
      ...notification,
      active: true,
      state: "pending",
      attempts: 0,
      leaseUntil: 0,
      recipients: recipients.slice(offset, offset + 100),
    });
    ids.push(ref.id);
  }
  return ids;
}

interface ClaimedPush extends PushJob {
  id: string;
  session?: PushSession;
}
interface PushUpdate {
  job: ClaimedPush;
  disableTokens: PushRecipient[];
}
type HttpRequest = (url: string, options: RequestInit) => Promise<Response>;

function scheduled(job: PushJob) {
  const active = job.recipients.filter(
    (recipient) =>
      recipient.state === "pending" || recipient.state === "receipt",
  );
  const states = new Set(job.recipients.map((recipient) => recipient.state));
  const state = pushStates.find((state) => states.has(state)) ?? "expired";
  return {
    active: active.length > 0,
    state,
    nextAttempt: active.length
      ? Math.min(...active.map((recipient) => recipient.nextAttempt))
      : 0,
  };
}

const permanentErrors = [
  "DeviceNotRegistered",
  "MessageTooBig",
  "InvalidCredentials",
  "MismatchSenderId",
];

export function expoError(payload: Record<string, unknown>) {
  const details = isObject(payload.details) ? payload.details : {};
  return typeof details.error === "string" &&
    (permanentErrors.includes(details.error) ||
      details.error === "MessageRateExceeded")
    ? details.error
    : "Expo notification error";
}

export class PushDelivery {
  private pendingUpdate?: PushUpdate;
  private report = createErrorReporter("Push delivery");
  private nextSendAt = 0;

  constructor(
    private db: Firestore,
    private request: HttpRequest = fetch,
    private accessToken?: string,
    private users = new FirestoreUsers(db),
  ) {}

  private async post(endpoint: string, body: object) {
    const response = await this.request(
      `https://exp.host/--/api/v2/push/${endpoint}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.accessToken
            ? { authorization: `Bearer ${this.accessToken}` }
            : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Expo HTTP ${response.status}`);
    }
    const payload: unknown = await response.json();
    if (!isObject(payload) || payload.errors)
      throw new Error("Invalid Expo response");
    return payload.data;
  }

  private deadline(
    job: PushJob,
    recipient: PushRecipient,
    state = recipient.state,
  ) {
    return state === "receipt" ? recipient.receiptExpiresAt! : job.expiresAt;
  }

  private message(job: ClaimedPush, recipient: PushRecipient) {
    const base = {
      to: recipient.expoPushToken,
      priority: "high",
      ttl: Math.max(1, Math.ceil((job.expiresAt - Date.now()) / 1000)),
    };
    const revision = job.pagerRevision ?? 0;
    const pager =
      job.pagerSessionId && revision
        ? {
            messageId: job.messageId,
            pagerSessionId: job.pagerSessionId,
            pagerRevision: job.session?.revision ?? revision,
          }
        : undefined;
    const {
      disabledRegions: disabled,
      androidPagerRows,
      iosPagerAlerts,
    } = this.users.pagerSettings(recipient);
    const rows = job.session ?? job;
    const title = rows.title
      .split("\n")
      .filter(
        (_, i) => !rows.rowRegions || !disabled.includes(rows.rowRegions[i]!),
      )
      .join("\n");
    // A later region may be this device's first alert. Only subsequent
    // visible units can update an existing Android notification.
    const visibleRevision =
      job.rowRegions?.filter((region) => !disabled.includes(region)).length ??
      revision;
    if (pager && visibleRevision > 1 && androidPagerRows)
      return {
        ...base,
        data: { ...pager, pagerTitle: title, pagerBody: job.body },
      };

    const interruptionLevel =
      pager &&
      iosPagerAlerts &&
      showsContent(job.body, {
        showTestMessages: false,
        showVajaMessages: false,
      })
        ? iosPagerAlerts
        : null;
    return {
      ...base,
      title,
      body: job.body,
      data:
        pager ??
        (job.kind === "downtime"
          ? { kind: "downtime" }
          : { messageId: job.messageId }),
      // iOS supplies the default critical sound when none is specified.
      ...(interruptionLevel !== "critical" && { sound: "default" }),
      ...(interruptionLevel && { interruptionLevel, relevanceScore: 1 }),
      channelId: "pager-alerts",
      ...(pager && {
        tag: pager.pagerSessionId,
        collapseId: pager.pagerSessionId,
        ...(title.includes("\n") && { categoryId: "pager-units" }),
      }),
    };
  }

  private async claim(id: string): Promise<ClaimedPush | null> {
    const ref = this.db.collection("pushJobs").doc(id);
    return this.db.runTransaction(async (tx) => {
      const stored = (await tx.get(ref)).data() as PushJob | undefined;
      const now = Date.now();
      if (
        !stored?.active ||
        stored.nextAttempt > now ||
        stored.leaseUntil > now
      )
        return null;
      // Retried sends must not replace a title that already contains more units.
      const latestSession =
        stored.state === "pending" && stored.pagerSessionId && stored.messageId
          ? ((
              await tx.get(
                this.db.collection("pushSessions").doc(stored.messageId),
              )
            ).data() as PushSession | undefined)
          : undefined;
      const job = {
        ...stored,
        id,
        session:
          latestSession?.id === stored.pagerSessionId
            ? latestSession
            : undefined,
        recipients: stored.recipients.map((recipient) => ({ ...recipient })),
        attempts: stored.attempts + 1,
        leaseUntil: now + 30_000,
      };
      for (const recipient of job.recipients) {
        if (recipient.state !== "pending" && recipient.state !== "receipt")
          continue;
        if (this.deadline(job, recipient) <= now) recipient.state = "expired";
        else if (recipient.nextAttempt <= now) recipient.attempts++;
      }
      const schedule = scheduled(job);
      tx.update(ref, {
        ...schedule,
        recipients: job.recipients,
        attempts: job.attempts,
        leaseUntil: schedule.active ? job.leaseUntil : 0,
      });
      return schedule.active ? job : null;
    });
  }

  private retry(
    job: PushJob,
    recipient: PushRecipient,
    state: "pending" | "receipt",
    error: string,
  ) {
    const now = Date.now();
    recipient.state =
      this.deadline(job, recipient, state) > now ? state : "expired";
    recipient.nextAttempt =
      now + Math.min(60_000, 1000 * 2 ** Math.min(recipient.attempts - 1, 6));
    recipient.lastError = error;
  }

  private failure(
    job: PushJob,
    recipient: PushRecipient,
    payload: Record<string, unknown>,
    disableTokens: PushRecipient[],
  ) {
    const error = expoError(payload);
    if (permanentErrors.includes(error)) {
      recipient.state = "failed";
      recipient.lastError = error;
      if (error === "DeviceNotRegistered") disableTokens.push(recipient);
    } else this.retry(job, recipient, "pending", error);
  }

  private async flush() {
    if (!this.pendingUpdate) return;
    const { job, disableTokens } = this.pendingUpdate;
    await this.db.runTransaction(async (tx) => {
      const ref = this.db.collection("pushJobs").doc(job.id);
      const current = (await tx.get(ref)).data() as PushJob | undefined;
      if (!current?.active || current.attempts !== job.attempts) return;
      const refs = disableTokens.map((recipient) =>
        this.db.collection("users").doc(recipient.deviceId),
      );
      const devices = refs.length ? await tx.getAll(...refs) : [];
      const lastError = job.recipients.find(
        (recipient) => recipient.lastError,
      )?.lastError;
      if (job.recipients.every((recipient) => recipient.state === "sent"))
        tx.delete(ref);
      else
        tx.update(ref, {
          ...scheduled(job),
          recipients: job.recipients,
          leaseUntil: 0,
          ...(lastError ? { lastError } : {}),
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
    this.pendingUpdate = undefined;
  }

  async run(ids: string[]) {
    // Keep accepted tickets until Firestore acknowledges their writes.
    await this.flush();
    const id = ids[0];
    if (!id) return;
    await this.users.ready();
    // Throttle before claiming, so waiting never consumes the job's lease.
    if (this.nextSendAt > Date.now())
      await Bun.sleep(this.nextSendAt - Date.now());
    const job = await this.claim(id);
    if (!job) return;
    const disableTokens: PushRecipient[] = [];
    for (const state of ["pending", "receipt"] as const) {
      let recipients = job.recipients.filter(
        (recipient) =>
          recipient.state === state && recipient.nextAttempt <= Date.now(),
      );
      let results: unknown[];
      try {
        recipients = recipients.filter((recipient) => {
          // A disconnected roster throws here, so no stale approval can send.
          if (
            state === "pending" &&
            !this.users.authorized(recipient, job.kind, job.body, job.region)
          ) {
            recipient.state = "failed";
            recipient.lastError =
              job.kind === "downtime"
                ? "Device approval, token or downtime preference changed"
                : "Device approval, token or message preference changed";
            return false;
          }
          if (this.deadline(job, recipient) > Date.now()) return true;
          recipient.state = "expired";
          return false;
        });
        if (!recipients.length) continue;
        if (job.leaseUntil - Date.now() < 10_000)
          throw new Error("Push lease is too close to expiry");

        if (state === "pending") {
          this.nextSendAt = Date.now() + 167;
          const tickets = await this.post(
            "send",
            recipients.map((recipient) => this.message(job, recipient)),
          );
          if (!Array.isArray(tickets))
            throw new Error("Invalid Expo ticket or receipt response");
          results = tickets;
        } else {
          const ids = recipients.map((recipient) => recipient.ticketId!);
          const receipts = await this.post("getReceipts", { ids });
          if (!isObject(receipts))
            throw new Error("Invalid Expo ticket or receipt response");
          results = ids.map((id) => receipts[id]);
        }
      } catch (error) {
        for (const recipient of recipients)
          this.retry(
            job,
            recipient,
            state,
            error instanceof Error ? error.message : "Expo request failed",
          );
        continue;
      }
      for (const [index, recipient] of recipients.entries()) {
        const result = results[index];
        if (!isObject(result))
          this.retry(job, recipient, state, "Expo result not available");
        else if (result.status === "error")
          this.failure(job, recipient, result, disableTokens);
        else if (result.status === "ok" && state === "receipt")
          recipient.state = "sent";
        else if (
          result.status === "ok" &&
          typeof result.id === "string" &&
          result.id.trim()
        ) {
          const now = Date.now();
          recipient.state = "receipt";
          recipient.ticketId = result.id;
          recipient.nextAttempt = now + 15 * 60_000;
          recipient.receiptExpiresAt = now + 24 * 3_600_000;
        } else this.retry(job, recipient, state, "Invalid Expo result");
      }
    }
    this.pendingUpdate = { job, disableTokens };
    this.report(
      job.recipients.find((recipient) => recipient.lastError)?.lastError ??
        null,
    );
    await this.flush();
  }
}
