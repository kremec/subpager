import type { PagerReception, SpinEvent } from "../../../shared/events";
import {
  FieldValue,
  type DocumentData,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import {
  defaultModel,
  isOpenAIPaused,
  OpenAIError,
  openAIRetry,
  type HttpRequest,
} from "../openai";
import { createErrorReporter, logInfo } from "../log";
import { hasSpinReport, publicSpinEvent, spinRevision } from "./feed";

import { geocodeSpinAddress, type SpinAddress } from "./geocode";
import { requestSpinMatch, type SpinDecision } from "./match";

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

// A report belongs to all its links; delete it only with the last one.
export async function orphanedSpinEvent(
  tx: Transaction,
  pagerEvent: DocumentSnapshot,
) {
  const id = pagerEvent.get("spinEvent.id");
  if (!id) return;
  const db = pagerEvent.ref.firestore;
  const links = await tx.get(
    db.collection("pagerEvents").where("spinEvent.id", "==", id).limit(2),
  );
  if (links.size === 1) return db.collection("spinEvents").doc(id);
}

// Publish the report, its feed copies and any needed rechecks atomically.
export async function updateSpinReport(
  tx: Transaction,
  previous: DocumentSnapshot,
  report: SpinEvent,
  revision: string,
  publishingId?: string,
) {
  const db = previous.ref.firestore;
  const links = await tx.get(
    db.collection("pagerEvents").where("spinEvent.id", "==", report.id),
  );
  const others = links.docs.filter((doc) => doc.id !== publishingId);
  const now = Date.now();
  const reviews = await Promise.all(
    others.map(async (pagerEvent) => {
      const expiresAt = matchingDeadline(pagerEvent.data());
      if (expiresAt <= now) return;
      const job = await tx.get(db.collection("spinJobs").doc(pagerEvent.id));
      return { job, expiresAt };
    }),
  );
  const updatedAt = FieldValue.serverTimestamp();
  tx.update(
    previous.ref,
    { ...report, updatedAt },
    { lastUpdateTime: previous.updateTime },
  );
  for (const pagerEvent of others)
    tx.update(pagerEvent.ref, { spinEvent: report, updatedAt });
  for (const review of reviews)
    if (review)
      tx.set(review.job.ref, {
        ...pendingSpinJob(review.expiresAt, review.job, now),
        state: "waiting",
        reviewEventId: report.id,
        checkedRevision: revision,
      });
}

export async function unlinkSpinEvent(db: Firestore, pagerEventId: string) {
  return db.runTransaction(async (tx) => {
    const rootRef = db.collection("pagerEvents").doc(pagerEventId);
    const root = await tx.get(rootRef);
    if (!root.exists) throw new Error("Pager event not found");
    if (root.get("deleted") === true) return false;
    const eventId = root.get("spinEvent.id");
    if (typeof eventId !== "string") return false;
    const orphan = await orphanedSpinEvent(tx, root);
    const expiresAt = matchingDeadline(root.data()!);
    const jobRef = db.collection("spinJobs").doc(pagerEventId);
    const job = await tx.get(jobRef);
    tx.update(rootRef, {
      spinEvent: FieldValue.delete(),
      spinRejectedEventIds: FieldValue.arrayUnion(eventId),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (orphan) tx.delete(orphan);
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
      const pagerEvent = await tx.get(
        this.db.collection("pagerEvents").doc(id),
      );
      const data = pagerEvent.data();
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
        data.spinEvent?.id !== job.reviewEventId ||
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
        currentLinkId: data.spinEvent?.id,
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
      const pagerEventRef = this.db.collection("pagerEvents").doc(job.id);
      const pagerEvent = await tx.get(pagerEventRef);
      if (
        !pagerEvent.exists ||
        pagerEvent.get("deleted") === true ||
        pagerEvent.get("spinEvent.id") !== job.currentLinkId
      ) {
        tx.delete(ref);
        return;
      }
      const oldId = job.currentLinkId;
      const changed = oldId !== current.result?.id;
      const orphan = changed
        ? await orphanedSpinEvent(tx, pagerEvent)
        : undefined;
      let report = current.result && publicSpinEvent(current.result);
      if (report) {
        const event = await tx.get(
          this.db.collection("spinEvents").doc(report.id),
        );
        if (!event.exists)
          tx.create(event.ref, {
            ...report,
            updatedAt: FieldValue.serverTimestamp(),
          });
        else {
          const published = publicSpinEvent({
            ...event.data(),
            id: event.id,
          } as SpinEvent);
          if (hasSpinReport(report) && !hasSpinReport(published)) {
            report = { ...published, ...report };
            await updateSpinReport(tx, event, report, "", job.id);
          } else report = published;
        }
      }
      tx.update(pagerEventRef, {
        spinEvent: report ?? FieldValue.delete(),
        ...(oldId &&
          changed && { spinRejectedEventIds: FieldValue.arrayUnion(oldId) }),
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (orphan) tx.delete(orphan);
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
        !hasSpinReport(current.result)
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
