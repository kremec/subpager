import { isDeepStrictEqual } from "node:util";

import {
  FieldValue,
  type Firestore,
  type QueryDocumentSnapshot,
} from "firebase-admin/firestore";

import { watchQuery } from "@/firestore/watch-query";
import { extractLocation } from "@/location";
import { createErrorReporter, errorMessage } from "@/log";
import { OpenAIError } from "@/openai";
import { newEventJob } from "@/pager/event-job";
import { schedule } from "@/schedule";
import { GeocodeError } from "@/spin/geocode";
import { publishSpinMatch } from "@/spin/publish";
import { hasNewReports, revalidateReview, reviewReports } from "@/spin/review";
import {
  EventJobState,
  type EventClaim,
  type EventJob,
  type EventResult,
} from "@/types/pager/event-job";
import { spinReport, type SpinCatalog } from "@/types/spin/catalog";

const MAX_ATTEMPTS = 5;

type ListedJob = EventJob & { id: string };

export function startEventJobs(
  db: Firestore,
  catalog: SpinCatalog = { reports: [], revision: "" },
  key = "",
) {
  const report = createErrorReporter("Event processing");
  let apiPausedUntil = 0;
  let jobs: ListedJob[] = [];
  let pending: { job: EventClaim; result: EventResult } | undefined;

  // The claim transaction rechecks this deadline against the latest job.
  function dueAt(job: EventJob) {
    const locating = job.state === EventJobState.LOCATION;
    const canProcess = key && (locating || hasNewReports(job, catalog));
    const attempt = canProcess
      ? Math.max(apiPausedUntil, job.nextAttempt)
      : Infinity;

    // Even receivers without an API key can remove expired matching jobs.
    const due = locating ? attempt : Math.min(attempt, job.expiresAt);
    return Math.max(job.leaseUntil, due);
  }

  function readyLocation() {
    const ready = jobs.find(
      (job) => job.state === EventJobState.LOCATION && dueAt(job) <= Date.now(),
    );
    return ready && { id: ready.id, at: 0 };
  }

  function next() {
    if (pending) return { id: pending.job.id, at: 0 };
    // Ready location extractions take precedence over report matching.
    // Find them first: dueAt scans the catalog for every waiting job.
    const location = readyLocation();
    if (location) return location;
    const work = jobs.map((job) => ({ id: job.id, at: dueAt(job) }));
    // A location can become ready during the scan.
    return readyLocation() ?? work.sort((a, b) => a.at - b.at)[0];
  }

  async function claim(id: string): Promise<EventClaim | undefined> {
    const ref = db.collection("eventJobs").doc(id);
    const eventRef = db.collection("pagerEvents").doc(id);
    // The listener only hints whether to include the page in the first read.
    const listed = jobs.find((job) => job.id === id);
    const likelyExpired =
      listed?.state === EventJobState.WAITING && listed.expiresAt <= Date.now();
    return db.runTransaction(async (tx) => {
      const [stored, page] = likelyExpired
        ? [await tx.get(ref)]
        : await tx.getAll(ref, eventRef);
      const job = stored!.data() as EventJob | undefined;
      const locating = job?.state === EventJobState.LOCATION;
      let now = Date.now();
      let due = job ? dueAt(job) : Infinity;
      const event =
        page ??
        (job && due <= now && (locating || job.expiresAt > now)
          ? await tx.get(eventRef)
          : undefined);
      if (event && !page && job) {
        // The job can expire or the catalog can change during the extra read.
        now = Date.now();
        due = dueAt(job);
      }
      if (!job || due > now) {
        // The listener is behind. Don't try the same job again right away.
        jobs = jobs.filter((listed) => listed.id !== id);
        if (job) jobs.push({ ...job, id });
        return;
      }

      const obsolete =
        !event?.exists ||
        event.get("deleted") ||
        event.get("spinEvent.id") !== job.reviewEventId;
      const expired = !locating && job.expiresAt <= now;
      if (obsolete || expired || job.failures >= MAX_ATTEMPTS) {
        // Failed extraction still allows matching against the original text.
        if (locating && !obsolete) tx.set(ref, newEventJob(job.expiresAt));
        else tx.delete(ref);
        return;
      }

      // The corrected page and job can arrive before the catalog snapshot.
      // Don't let a stale review permanently reject the corrected incident.
      if (job.reviewEventId) {
        const linked = catalog.reports.find(
          ({ event }) => event.id === job.reviewEventId,
        );
        if (
          !isDeepStrictEqual(
            linked?.event,
            spinReport.safeParse(event.get("spinEvent")).data,
          )
        ) {
          tx.update(ref, { checkedRevision: catalog.revision });
          return;
        }
      }

      const lease = {
        claimId: crypto.randomUUID(),
        // Leaves time to retry a failed write before another receiver pays again.
        leaseUntil: now + 180_000,
        failures: job.failures + 1,
      };
      tx.update(ref, lease);
      return {
        ...job,
        ...lease,
        id,
        eventRef,
        content: event.get("content"),
        receptions: event.get("receptions"),
        location: event.get("location"),
        spinRejectedEventIds: event.get("spinRejectedEventIds"),
      };
    });
  }

  async function processJob(job: EventClaim): Promise<EventResult> {
    try {
      const result = await (job.state === EventJobState.LOCATION
        ? extractLocation(job.content, key)
        : reviewReports(job, catalog, key));
      report(null);
      return result;
    } catch (error) {
      report(errorMessage(error));
      const status = error instanceof OpenAIError ? error.status : undefined;
      const { failures } = job;
      if (status === 401 || status === 403 || status === 429) {
        // The account is the problem, not this page.
        apiPausedUntil = Date.now() + 3_600_000;
        return { nextAttempt: apiPausedUntil, failures: failures - 1 };
      }
      // Matching can wait for GURS. Nothing has been paid for yet.
      if (error instanceof GeocodeError)
        return { nextAttempt: Date.now() + 600_000, failures: failures - 1 };
      if (status === 400 || failures >= MAX_ATTEMPTS)
        return { nextAttempt: Date.now(), failures: MAX_ATTEMPTS };
      const delay = 15_000 * 2 ** (failures - 1);
      return { nextAttempt: Date.now() + delay, failures };
    }
  }

  async function commit(job: EventClaim, result: EventResult) {
    const ref = db.collection("eventJobs").doc(job.id);
    await db.runTransaction(async (tx) => {
      const [current] = await tx.getAll(ref, {
        fieldMask: ["claimId", "expiresAt"],
      });
      // Another receiver, a manual edit or a deletion can invalidate the claim.
      if (current!.get("claimId") !== job.claimId) return;

      if ("nextAttempt" in result) {
        tx.update(ref, { leaseUntil: 0, ...result });
        return;
      }

      const expiresAt: number = current!.get("expiresAt");
      let next: EventJob | undefined;
      if ("location" in result) {
        const updatedAt = FieldValue.serverTimestamp();
        if (result.location) tx.update(job.eventRef, { ...result, updatedAt });
        if (expiresAt > Date.now()) next = newEventJob(expiresAt);
      } else {
        const review = revalidateReview(job, catalog, result, expiresAt);
        if (!review) {
          tx.update(ref, { leaseUntil: 0, failures: job.failures - 1 });
          return;
        }
        next = await publishSpinMatch(tx, job, review, expiresAt);
      }

      if (next) tx.set(ref, next);
      else tx.delete(ref);
    });
  }

  async function run({ id }: { id: string }) {
    // Retry a failed write without repeating the paid work.
    if (!pending) {
      const job = await claim(id);
      if (!job) return;
      pending = { job, result: await processJob(job) };
    }
    await commit(pending.job, pending.result);
    pending = undefined;
  }

  const timer = schedule("eventJobs", next, run);
  const query = db.collection("eventJobs").where("active", "==", true);
  // Firestore reuses immutable snapshots for unchanged documents.
  const decoded = new WeakMap<QueryDocumentSnapshot, ListedJob>();
  const unsubscribe = watchQuery("eventJobs", query, (docs) => {
    jobs = docs.map((doc) => {
      const cached = decoded.get(doc);
      if (cached) return cached;
      const job = { ...(doc.data() as EventJob), id: doc.id };
      decoded.set(doc, job);
      return job;
    });
    timer.wake();
  });

  return {
    wake: timer.wake,
    stop() {
      unsubscribe();
      return timer.stop();
    },
  };
}
