import {
  FieldValue,
  Timestamp,
  type DocumentData,
  type DocumentSnapshot,
  type Firestore,
} from "firebase-admin/firestore";
import type { PagerReception } from "./pager-group";
import {
  defaultModel,
  isOpenAIPaused,
  OpenAIError,
  openAIRetry,
  type HttpRequest,
} from "./openai";
import { createErrorReporter, logInfo } from "./log";
import {
  hasSpinReport,
  publicSpinEvent,
  spinRevision,
  type SpinEvent,
} from "./spin-feed";

import { geocodeSpinAddress, type SpinAddress } from "./spin-geocode";
import { requestSpinMatch, type SpinDecision } from "./spin-match";

export const SPIN_MATCHING_HORIZON = 3 * 86_400_000;

// A replacement must invalidate every outstanding claim on the old job.
export function pendingSpinJob(
  expiresAt: number,
  previous?: DocumentSnapshot,
  now = Date.now(),
): SpinJob {
  return {
    active: true,
    state: "pending",
    expiresAt,
    nextAttempt: now,
    attempts: previous ? (previous.get("attempts") ?? 0) + 1 : 0,
    failures: 0,
    leaseUntil: 0,
  };
}

function matchingDeadline(data: DocumentData) {
  return Date.parse(data.receptions?.at(-1)?.time) + SPIN_MATCHING_HORIZON;
}

function canSeed(data: DocumentData) {
  return (
    data.deleted !== true &&
    (!data.spinEventId || data.spinMatchStatus === "provisional") &&
    data.type !== "tone" &&
    !!data.content &&
    matchingDeadline(data) > Date.now()
  );
}

export async function unlinkSpinEvent(db: Firestore, messageId: string) {
  return db.runTransaction(async (tx) => {
    const rootRef = db.collection("messages").doc(messageId);
    const root = await tx.get(rootRef);
    if (!root.exists) throw new Error("Pager message not found");
    if (root.get("deleted") === true) return false;
    const eventId = root.get("spinEventId");
    if (typeof eventId !== "string") return false;
    const links = await tx.get(
      db.collection("messages").where("spinEventId", "==", eventId),
    );
    const expiresAt = matchingDeadline(root.data()!);
    const jobRef = db.collection("spinJobs").doc(messageId);
    const job = await tx.get(jobRef);
    const rejected = root.get("spinRejectedEventIds");
    tx.update(rootRef, {
      spinEventId: FieldValue.delete(),
      spinMatchStatus: FieldValue.delete(),
      spinRejectedEventIds: [
        ...new Set([...(Array.isArray(rejected) ? rejected : []), eventId]),
      ],
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (
      !links.docs.some(
        (link) => link.id !== messageId && link.get("deleted") !== true,
      )
    )
      tx.delete(db.collection("spinEvents").doc(eventId));
    if (expiresAt > Date.now()) tx.set(jobRef, pendingSpinJob(expiresAt, job));
    else tx.delete(jobRef);
    return true;
  });
}

export interface SpinJob {
  active: boolean;
  state: "pending" | "waiting" | "ready" | "failed";
  expiresAt: number;
  nextAttempt: number;
  attempts: number;
  failures: number;
  leaseUntil: number;
  checkedRevision?: string;
  checkedReports?: string[];
  result?: SpinEvent;
  reviewEventId?: string;
  reviewStatus?: SpinDecision["currentLinkStatus"];
  reviewAfterPublish?: boolean;
  lastError?: string;
}
interface ClaimedSpin extends SpinJob {
  id: string;
  content: string;
  receivedAt: string;
  location?: string;
  locationAddress?: string;
  currentLinkId?: string;
  rejectedEventIds: string[];
  unitName: string;
}
interface Catalog {
  ready: boolean;
  revision: string;
  events: SpinEvent[];
}

export class SpinMatching {
  pausedUntil = 0;
  private pendingResult?: {
    job: ClaimedSpin;
    result: SpinEvent | null;
    revision: string;
    reports: string[];
    reviewStatus: SpinDecision["currentLinkStatus"];
  };
  private report = createErrorReporter("SPIN matching");
  private addresses = new Map<string, SpinAddress[]>();
  constructor(
    private db: Firestore,
    private catalog: Catalog,
    private key = "",
    private model = defaultModel,
    private request: HttpRequest = fetch,
    private geocode = geocodeSpinAddress,
  ) {}

  canRun(job: {
    state: string;
    checkedRevision?: string;
    checkedReports?: string[];
    expiresAt?: number;
  }) {
    if (
      job.state === "ready" ||
      (job.expiresAt !== undefined && job.expiresAt <= Date.now())
    )
      return true;
    if (!this.key || !this.catalog.ready || !this.catalog.events.length)
      return false;
    if (job.state !== "waiting") return true;
    if (job.checkedRevision === this.catalog.revision) return false;
    const checked = new Set(job.checkedReports);
    return this.catalog.events.some(
      (event) => !checked.has(spinRevision(event)),
    );
  }

  // Seed only the recent matching horizon, never scan the entire history.
  async seed() {
    const cutoff = Date.now() - SPIN_MATCHING_HORIZON;
    const messages = await this.db
      .collection("messages")
      .where("updatedAt", ">=", Timestamp.fromMillis(cutoff))
      .get();
    for (const message of messages.docs) {
      if (!canSeed(message.data())) continue;
      const ref = this.db.collection("spinJobs").doc(message.id);
      await this.db.runTransaction(async (tx) => {
        const [job, current] = await Promise.all([
          tx.get(ref),
          tx.get(message.ref),
        ]);
        const data = current.data();
        if (job.exists || !data || !canSeed(data)) return;
        tx.create(ref, {
          ...pendingSpinJob(matchingDeadline(data)),
          ...(data.spinEventId ? { reviewEventId: data.spinEventId } : {}),
        });
      });
    }
  }

  async review(eventId: string) {
    const messages = await this.db
      .collection("messages")
      .where("spinEventId", "==", eventId)
      .get();
    for (const message of messages.docs) {
      const data = message.data();
      if (data.deleted === true || !(matchingDeadline(data) > Date.now()))
        continue;
      const ref = this.db.collection("spinJobs").doc(message.id);
      await this.db.runTransaction(async (tx) => {
        const [job, current] = await Promise.all([
          tx.get(ref),
          tx.get(message.ref),
        ]);
        const data = current.data();
        if (!data || data.spinEventId !== eventId || data.deleted === true)
          return;
        const expiresAt = matchingDeadline(data);
        if (!(expiresAt > Date.now())) return;
        tx.set(ref, {
          ...pendingSpinJob(expiresAt, job),
          state: "waiting",
          reviewEventId: eventId,
          checkedRevision: this.catalog.revision,
        });
      });
    }
  }

  private async claim(id: string): Promise<ClaimedSpin | null> {
    const ref = this.db.collection("spinJobs").doc(id);
    return this.db.runTransaction(async (tx) => {
      const job = (await tx.get(ref)).data() as SpinJob | undefined;
      const now = Date.now();
      if (!job?.active || job.leaseUntil > now) return null;
      if (job.state !== "ready" && job.expiresAt <= now) {
        tx.delete(ref);
        return null;
      }
      if (
        job.nextAttempt > now ||
        !this.canRun(job) ||
        (job.state !== "ready" && this.pausedUntil > now)
      )
        return null;
      if (job.state !== "ready" && job.leaseUntil > 0) {
        tx.update(ref, {
          ...openAIRetry(job.failures),
          lastError: "SPIN worker did not finish before its lease expired",
        });
        return null;
      }
      // Wait for the initial extraction. During a retry outage, match without
      // the address and keep any paid result that is already ready to publish.
      if (job.state !== "ready") {
        const location = await tx.get(
          this.db.collection("locationJobs").doc(id),
        );
        if (location.get("active") && location.get("nextAttempt") <= now) {
          tx.update(ref, { nextAttempt: now + 60_000 });
          return null;
        }
      }
      const message = await tx.get(this.db.collection("messages").doc(id));
      const data = message.data();
      const receptions: PagerReception[] = Array.isArray(data?.receptions)
        ? data.receptions.filter(
            (reception: PagerReception) =>
              Number.isSafeInteger(reception?.ric) &&
              typeof reception.time === "string" &&
              Number.isFinite(Date.parse(reception.time)),
          )
        : [];
      const receivedAt = receptions.at(-1)?.time;
      if (
        !data ||
        ((data.spinEventId || job.reviewEventId) &&
          data.spinEventId !== job.reviewEventId) ||
        data.deleted === true ||
        data.type === "tone" ||
        typeof data.content !== "string" ||
        !data.content ||
        !receivedAt ||
        (job.state !== "ready" &&
          Date.parse(receivedAt) + SPIN_MATCHING_HORIZON <= now)
      ) {
        tx.delete(ref);
        return null;
      }
      const claimed = {
        ...job,
        id,
        content: data.content,
        receivedAt,
        ...(typeof data.spinEventId === "string"
          ? { currentLinkId: data.spinEventId }
          : {}),
        rejectedEventIds: Array.isArray(data.spinRejectedEventIds)
          ? data.spinRejectedEventIds.filter(
              (id): id is string => typeof id === "string",
            )
          : [],
        unitName: [
          ...new Set(receptions.map((row) => row.unitName).filter(Boolean)),
        ].join(", "),
        attempts: job.attempts + 1,
        leaseUntil: now + 60_000,
        ...(typeof data.location === "string"
          ? { location: data.location }
          : {}),
        ...(typeof data.locationAddress === "string"
          ? { locationAddress: data.locationAddress }
          : {}),
      };
      tx.update(ref, {
        attempts: claimed.attempts,
        leaseUntil: claimed.leaseUntil,
      });
      return claimed;
    });
  }

  private async fail(job: ClaimedSpin, error: string, status?: number) {
    this.report(error);
    const retry = openAIRetry(job.failures, status);
    if (isOpenAIPaused(error)) this.pausedUntil = retry.nextAttempt;
    const ref = this.db.collection("spinJobs").doc(job.id);
    await this.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data() as SpinJob | undefined;
      if (!current?.active || current.attempts !== job.attempts) return;
      tx.update(ref, { ...retry, lastError: error });
    });
  }

  private async saveResult() {
    if (!this.pendingResult) return;
    const { job, result, revision, reports, reviewStatus } = this.pendingResult;
    const ref = this.db.collection("spinJobs").doc(job.id);
    await this.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data() as SpinJob | undefined;
      if (!current?.active || current.attempts !== job.attempts) return;
      // Only the matching receiver can tell whether its catalog changed mid-request.
      const stale =
        current.expiresAt > Date.now() && revision !== this.catalog.revision;
      const ready = !stale && (result !== null || reviewStatus === "invalid");
      tx.update(ref, {
        state: ready ? "ready" : "waiting",
        result: ready && result ? result : FieldValue.delete(),
        checkedRevision: revision,
        checkedReports: stale
          ? FieldValue.delete()
          : [...new Set([...(current.checkedReports ?? []), ...reports])],
        reviewStatus: stale ? FieldValue.delete() : reviewStatus,
        reviewAfterPublish:
          current.state === "ready" && current.reviewAfterPublish
            ? true
            : FieldValue.delete(),
        failures: 0,
        leaseUntil: 0,
        nextAttempt: Date.now(),
        lastError: FieldValue.delete(),
      });
    });
    this.pendingResult = undefined;
  }

  private async publish(job: ClaimedSpin) {
    const ref = this.db.collection("spinJobs").doc(job.id);
    await this.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data() as SpinJob | undefined;
      if (
        !current?.active ||
        current.state !== "ready" ||
        current.attempts !== job.attempts
      )
        return;
      if (
        !current.result &&
        !(job.currentLinkId && current.reviewStatus === "invalid")
      )
        throw new Error("Missing SPIN match report");
      // A full report may arrive after we saved a provisional decision.
      if (
        current.result &&
        !hasSpinReport(current.result) &&
        current.expiresAt > Date.now() &&
        this.catalog.events.some(
          (event) => event.id === current.result!.id && hasSpinReport(event),
        )
      ) {
        tx.update(ref, {
          state: "waiting",
          result: FieldValue.delete(),
          reviewStatus: FieldValue.delete(),
          leaseUntil: 0,
          nextAttempt: Date.now(),
        });
        return;
      }
      const messageRef = this.db.collection("messages").doc(job.id);
      const message = await tx.get(messageRef);
      if (
        !message.exists ||
        message.get("deleted") === true ||
        (message.get("spinEventId") ?? undefined) !== job.currentLinkId
      ) {
        tx.delete(ref);
        return;
      }
      const eventRef = current.result
        ? this.db.collection("spinEvents").doc(current.result.id)
        : undefined;
      const event = eventRef ? await tx.get(eventRef) : undefined;
      const oldId = job.currentLinkId;
      const changed = oldId !== current.result?.id;
      const otherLinks =
        oldId && changed
          ? await tx.get(
              this.db.collection("messages").where("spinEventId", "==", oldId),
            )
          : undefined;
      if (eventRef && current.result) {
        const report = {
          ...publicSpinEvent(current.result),
          updatedAt: FieldValue.serverTimestamp(),
        };
        if (!event?.exists) tx.create(eventRef, report);
        else if (
          hasSpinReport(current.result) &&
          !hasSpinReport({ ...event.data(), id: event.id } as SpinEvent)
        )
          tx.update(eventRef, report);
      }
      const status =
        current.result && !hasSpinReport(current.result)
          ? "provisional"
          : "confirmed";
      const rejected = message.get("spinRejectedEventIds");
      tx.update(messageRef, {
        spinEventId: current.result?.id ?? FieldValue.delete(),
        spinMatchStatus: current.result ? status : FieldValue.delete(),
        ...(oldId && changed
          ? {
              spinRejectedEventIds: [
                ...new Set([
                  ...(Array.isArray(rejected) ? rejected : []),
                  oldId,
                ]),
              ],
            }
          : {}),
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (
        otherLinks &&
        !otherLinks.docs.some(
          (link) => link.id !== job.id && link.get("deleted") !== true,
        )
      )
        tx.delete(this.db.collection("spinEvents").doc(oldId!));
      const reviewNewPaging =
        current.reviewAfterPublish && current.expiresAt > Date.now();
      const removedLink = !current.result && oldId;
      if (reviewNewPaging || removedLink)
        tx.update(ref, {
          state: "pending",
          reviewEventId: current.result?.id ?? FieldValue.delete(),
          result: FieldValue.delete(),
          reviewStatus: FieldValue.delete(),
          checkedRevision: FieldValue.delete(),
          checkedReports: FieldValue.delete(),
          reviewAfterPublish: FieldValue.delete(),
          leaseUntil: 0,
          nextAttempt: Date.now(),
        });
      else if (
        current.result &&
        current.expiresAt > Date.now() &&
        status === "provisional"
      )
        tx.update(ref, {
          state: "waiting",
          reviewEventId: current.result.id,
          checkedRevision: current.checkedRevision ?? "",
          result: FieldValue.delete(),
          reviewStatus: FieldValue.delete(),
          leaseUntil: 0,
        });
      else tx.delete(ref);
    });
  }

  private async match(job: ClaimedSpin) {
    const revision = this.catalog.revision;
    const reports = this.catalog.events.map(spinRevision);
    const events = this.catalog.events.filter(
      (event) => !job.rejectedEventIds.includes(event.id),
    );
    const startedAt = performance.now();
    let decision: SpinDecision;
    try {
      let addresses: SpinAddress[] = [];
      const addressLocation = job.locationAddress ?? job.location;
      if (addressLocation && events.some((event) => !hasSpinReport(event))) {
        const cached = this.addresses.get(addressLocation);
        addresses = cached ?? (await this.geocode(addressLocation));
        if (!cached && addresses.length) {
          if (this.addresses.size >= 200)
            this.addresses.delete(this.addresses.keys().next().value!);
          this.addresses.set(addressLocation, addresses);
        }
      }
      decision = await requestSpinMatch(
        job,
        events,
        addresses,
        this.key,
        this.model,
        this.request,
      );
      logInfo(
        `OpenAI SPIN result for call ${job.id}; model=${this.model}; durationMs=${Math.round(performance.now() - startedAt)}; result=${JSON.stringify(decision)}`,
      );
    } catch (error) {
      await this.fail(
        job,
        error instanceof Error ? error.message : "SPIN matching failed",
        error instanceof OpenAIError ? error.status : undefined,
      );
      return;
    }
    this.pendingResult = {
      job,
      result:
        decision.incidentId === null
          ? null
          : publicSpinEvent(
              events.find((event) => event.id === decision.incidentId)!,
            ),
      revision,
      reports,
      reviewStatus: decision.currentLinkStatus,
    };
    await this.saveResult();
    this.report(null);
  }

  async run(ids: string[]) {
    await this.saveResult();
    for (const id of ids) {
      const job = await this.claim(id);
      if (!job) continue;
      if (job.state === "ready") await this.publish(job);
      else await this.match(job);
      break;
    }
  }
}
