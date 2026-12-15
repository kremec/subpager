import {
  FieldValue,
  type Firestore,
  type Transaction,
  type DocumentSnapshot,
} from "firebase-admin/firestore";
import type { PagerReception, SpinEvent } from "../../shared/events";
import { extractLocation } from "./location";
import { createErrorReporter } from "./log";
import { OpenAIError, openAIRetry } from "./openai";
import { eventJob, linkSpinEvent } from "./spin";
import { hasSpinReport } from "./spin/feed";
import { geocodeSpinAddress, type SpinAddress } from "./spin/geocode";
import { requestSpinMatch } from "./spin/match";
import type { SpinSync } from "./spin/sync";

export interface EventJob {
  active: boolean;
  state: "location" | "pending" | "waiting" | "failed";
  expiresAt: number;
  nextAttempt: number;
  leaseUntil: number;
  failures: number;
  reviewEventId?: string;
  checkedRevision?: string;
  checkedReports?: string[];
  lastError?: string;
}

interface Claim extends EventJob {
  id: string;
  claimId: string;
  content: string;
  receptions: PagerReception[];
  location?: string | null;
  locationAddress?: string;
  spinRejectedEventIds?: string[];
}

type Result =
  | { location: string | null; address: string | null }
  | {
      revision: string;
      reports: string[];
      match?: SpinEvent;
      invalid: boolean;
    };

export class EventJobs {
  private pending?: { job: Claim; result: Result };
  private addresses = new Map<string, SpinAddress[]>();
  private report = createErrorReporter("Event processing");

  constructor(
    private db: Firestore,
    private catalog: SpinSync | undefined,
    private key = "",
  ) {}

  canRun(job: EventJob) {
    if (!this.key) return false;
    if (job.state === "location") return true;
    const catalog = this.catalog;
    if (!catalog?.events.length) return false;
    if (job.state !== "waiting") return true;
    if (job.checkedRevision === catalog.revision) return false;
    const checked = new Set(job.checkedReports);
    return catalog.reports.some((report) => !checked.has(report));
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
      if (job.nextAttempt > now || !this.canRun(job)) return;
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
        locationAddress: event.get("locationAddress"),
        spinRejectedEventIds: event.get("spinRejectedEventIds"),
      };
    });
  }

  private retry(job: EventJob, error: unknown) {
    const retry = openAIRetry(
      job.failures,
      error instanceof OpenAIError ? error.status : undefined,
    );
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
    const candidates = events.filter(
      (event) => !job.spinRejectedEventIds?.includes(event.id),
    );
    const query = job.locationAddress ?? job.location;
    let addresses: SpinAddress[] = [];
    if (query && candidates.some((event) => !hasSpinReport(event))) {
      const cached = this.addresses.get(query);
      addresses = cached ?? (await geocodeSpinAddress(query));
      if (!cached && addresses.length) {
        if (this.addresses.size >= 200)
          this.addresses.delete(this.addresses.keys().next().value!);
        this.addresses.set(query, addresses);
      }
    }
    const decision = await requestSpinMatch(
      {
        id: job.id,
        content: job.content,
        location: job.location,
        receivedAt: job.receptions.at(-1)!.time,
        currentLinkId: job.reviewEventId,
        unitName: [
          ...new Set(job.receptions.map((row) => row.unitName).filter(Boolean)),
        ].join(", "),
      },
      candidates,
      addresses,
      this.key,
    );
    return {
      revision,
      reports,
      match: candidates.find((event) => event.id === decision.incidentId),
      invalid: decision.currentLinkStatus === "invalid",
    };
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
          location: result.location,
          ...(result.address && { locationAddress: result.address }),
          updatedAt: FieldValue.serverTimestamp(),
        });
        if (expired) tx.delete(current.ref);
        else tx.set(current.ref, eventJob(expiresAt));
        return;
      }

      // Never publish a stale decision if new evidence arrived during inference.
      if (!expired && result.revision !== this.catalog?.revision) {
        tx.set(current.ref, eventJob(expiresAt, job.reviewEventId));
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
          state: "waiting",
          checkedRevision: result.revision,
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
      this.report(retry.lastError);
      await this.commit(job, (tx, current) => {
        tx.update(current.ref, retry);
      });
      return;
    }
    await this.publish();
  }
}
