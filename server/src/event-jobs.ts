import {
  FieldValue,
  type Firestore,
  type Transaction,
  type DocumentSnapshot,
} from "firebase-admin/firestore";
import type { SpinEvent } from "../../shared/events";
import { extractLocation, type LocationResult } from "./location";
import { createErrorReporter } from "./log";
import { OpenAIError, openAIRetry } from "./openai";
import { eventJob, linkSpinEvent, SPIN_MATCHING_HORIZON } from "./spin";
import { hasSpinReport } from "./spin/feed";
import { isSpinCandidate, matchSpinEvent, type SpinPager } from "./spin/match";
import type { SpinSync } from "./spin/sync";

export interface EventJob {
  active: boolean;
  state: "location" | "pending" | "lookup" | "waiting" | "failed";
  expiresAt: number;
  nextAttempt: number;
  leaseUntil: number;
  failures: number;
  reviewEventId?: string;
  checkedRevision?: string;
  checkedReports?: string[];
  lastError?: string;
}

interface Claim extends EventJob, SpinPager {
  claimId: string;
}

type Result =
  | LocationResult
  | {
      revision: string;
      reports: string[];
      match?: SpinEvent;
      invalid: boolean;
      deferred?: boolean;
    };

export class EventJobs {
  private pausedUntil = 0;
  private pending?: { job: Claim; result: Result };
  private report = createErrorReporter("Event processing");

  constructor(
    private db: Firestore,
    private catalog: SpinSync | undefined,
    private key = "",
  ) {}

  next(jobs: (EventJob & { id: string })[]) {
    let next;
    const now = Date.now();
    for (const job of jobs) {
      let at = this.canRun(job)
        ? Math.max(this.pausedUntil, job.nextAttempt)
        : Infinity;
      if (job.state !== "location") at = Math.min(at, job.expiresAt);
      at = Math.max(at, job.leaseUntil);
      if (job.state === "location" && at <= now) return { id: job.id, at };
      if (at < (next?.at ?? Infinity)) next = { id: job.id, at };
    }
    return next;
  }

  canRun(job: EventJob) {
    if (!this.key) return false;
    if (job.state === "location") return true;
    const catalog = this.catalog;
    if (!catalog?.events.length) return false;
    if (job.state === "pending") return true;
    if (job.state === "waiting" && job.checkedRevision === catalog.revision)
      return false;
    const checked = new Set(job.checkedReports);
    const dispatch = job.expiresAt - SPIN_MATCHING_HORIZON;
    return catalog.events.some(
      (event, i) =>
        !checked.has(catalog.reports[i]!) &&
        isSpinCandidate(event, dispatch, job.reviewEventId),
    );
  }

  private async claim(id: string): Promise<Claim | undefined> {
    const ref = this.db.collection("eventJobs").doc(id);
    return this.db.runTransaction(async (tx) => {
      const job = (await tx.get(ref)).data() as EventJob | undefined;
      const now = Date.now();
      if (!job?.active || job.leaseUntil > now) return;
      if (job.state !== "location" && job.expiresAt <= now) {
        tx.delete(ref);
        return;
      }
      if (this.pausedUntil > now || job.nextAttempt > now || !this.canRun(job))
        return;
      if (job.leaseUntil) {
        tx.update(ref, this.retry(job, new Error("Worker lease expired")));
        return;
      }
      const event = await tx.get(this.db.collection("pagerEvents").doc(id));
      if (
        !event.exists ||
        event.get("deleted") ||
        event.get("spinEvent.id") !== job.reviewEventId
      ) {
        tx.delete(ref);
        return;
      }
      const lease = { claimId: crypto.randomUUID(), leaseUntil: now + 60_000 };
      tx.update(ref, lease);
      return {
        ...job,
        ...lease,
        id,
        content: event.get("content"),
        receptions: event.get("receptions"),
        location: event.get("location"),
        spinRejectedEventIds: event.get("spinRejectedEventIds"),
      };
    });
  }

  private retry(job: EventJob, error: unknown) {
    const retry = openAIRetry(job.failures, error);
    const lastError = error instanceof Error ? error.message : String(error);
    // A bad extraction must not permanently prevent matching the original text.
    if (job.state === "location" && !retry.active)
      return {
        state: "pending",
        failures: 0,
        leaseUntil: 0,
        nextAttempt: Date.now(),
        lastError,
        claimId: FieldValue.delete(),
      };
    return {
      ...retry,
      state: retry.active ? job.state : "failed",
      lastError,
      claimId: FieldValue.delete(),
    };
  }

  private async match(job: Claim): Promise<Result> {
    const { events, reports, revision } = this.catalog!;
    const checked = new Set(job.checkedReports);
    const skipNarratives = events.every(
      (event, i) => !hasSpinReport(event) || checked.has(reports[i]!),
    );
    const decision = await matchSpinEvent(
      job,
      events,
      this.key,
      skipNarratives,
    );
    const deferred = decision.deferred && job.state !== "lookup";
    // A later unit can bring a previously excluded report into the window.
    const dispatch = Date.parse(job.receptions.at(-1)!.time);
    const evaluated = reports.filter((_, i) => {
      const event = events[i]!;
      return deferred
        ? hasSpinReport(event)
        : isSpinCandidate(event, dispatch, job.reviewEventId);
    });
    return { ...decision, revision, reports: evaluated, deferred };
  }

  // Commit only while we still own this claim. Requeues and deletions invalidate it.
  private async commit(
    job: Claim,
    write: (tx: Transaction, current: DocumentSnapshot) => Promise<void> | void,
  ) {
    const ref = this.db.collection("eventJobs").doc(job.id);
    await this.db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      if (current.get("claimId") === job.claimId) await write(tx, current);
    });
  }

  private async publish() {
    if (!this.pending) return;
    const { job, result } = this.pending;
    await this.commit(job, async (tx, current) => {
      const expiresAt: number = current.get("expiresAt");
      const expired = expiresAt <= Date.now();
      const pager = this.db.collection("pagerEvents").doc(job.id);
      if ("location" in result) {
        tx.update(pager, {
          ...result,
          updatedAt: FieldValue.serverTimestamp(),
        });
        if (expired) tx.delete(current.ref);
        else tx.set(current.ref, eventJob(expiresAt));
        return;
      }

      // Never publish a stale decision if new evidence arrived during inference.
      if (!expired && result.revision !== this.catalog?.revision) {
        tx.update(current.ref, { leaseUntil: 0, claimId: FieldValue.delete() });
        return;
      }
      let link = job.reviewEventId;
      if (result.match || result.invalid) {
        const event = await tx.get(pager);
        const report = await linkSpinEvent(tx, event, result.match);
        if (
          result.match &&
          hasSpinReport(result.match) &&
          report?.description === result.match.description
        ) {
          tx.delete(current.ref);
          return;
        }
        link = report?.id;
      }
      if (expired) tx.delete(current.ref);
      else
        tx.set(current.ref, {
          ...eventJob(expiresAt, link),
          // Retry a failed lookup once without paying to reassess the same narratives.
          state: result.deferred ? "lookup" : "waiting",
          nextAttempt: Date.now() + (result.deferred ? 60_000 : 0),
          ...(expiresAt === job.expiresAt && {
            checkedRevision: result.revision,
          }),
          checkedReports: [
            ...new Set([...(job.checkedReports ?? []), ...result.reports]),
          ],
        });
    });
    this.pending = undefined;
  }

  async run(id: string) {
    // If a write failed, retry the paid result before starting another request.
    if (this.pending) return this.publish();
    const job = await this.claim(id);
    if (!job) return;
    try {
      const result =
        job.state === "location"
          ? await extractLocation(job.content, this.key)
          : await this.match(job);
      this.pending = { job, result };
      this.report(null);
    } catch (error) {
      const retry = this.retry(job, error);
      if (error instanceof OpenAIError && error.blocked)
        this.pausedUntil = retry.nextAttempt;
      this.report(retry.lastError);
      await this.commit(job, (tx, current) => {
        tx.update(current.ref, retry);
      });
      return;
    }
    await this.publish();
  }
}
