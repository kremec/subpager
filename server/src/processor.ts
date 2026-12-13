import type { Firestore } from "firebase-admin/firestore";
import { PushDelivery } from "./notifications/delivery";
import { LocationExtraction } from "./location";
import { createErrorReporter, logInfo } from "./log";
import { isOpenAIPaused } from "./openai";
import { FirestoreUsers } from "./users";
import { SpinMatching } from "./spin";
import { SpinSync } from "./spin/sync";
import { SpinLive } from "./spin/live";

export interface ProcessorOptions {
  openaiApiKey?: string;
  expoAccessToken?: string;
  model?: string;
  spinRssUrl?: string;
  spinCachePath?: string;
  spinGroupId?: number;
}

interface ScheduledJob {
  id: string;
  state: string;
  nextAttempt: number;
  leaseUntil: number;
  lastError?: string;
  checkedRevision?: string;
  checkedReports?: string[];
  expiresAt?: number;
}

interface JobWorker {
  run(ids: string[]): Promise<void>;
  pausedUntil?: number;
  canRun?(job: ScheduledJob): boolean;
}

// One listener and one due timer per queue. No periodic Firestore reads.
class JobQueue {
  private jobs: ScheduledJob[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private unsubscribe: (() => void) | undefined;
  private stopped = false;
  private connected = false;
  private retryAt = 0;
  private report: ReturnType<typeof createErrorReporter>;

  constructor(
    private db: Firestore,
    private collection: "pushJobs" | "locationJobs" | "spinJobs",
    private worker: JobWorker,
  ) {
    this.report = createErrorReporter(collection);
  }

  start() {
    if (this.stopped) return;
    clearTimeout(this.reconnectTimer);
    this.unsubscribe = this.db
      .collection(this.collection)
      .where("active", "==", true)
      .onSnapshot(
        (snapshot) => {
          if (!this.connected) {
            this.report(null);
            logInfo(`${this.collection} listener connected`);
          }
          this.connected = true;
          this.jobs = snapshot.docs.map((doc) => ({
            id: doc.id,
            state: doc.get("state"),
            nextAttempt: doc.get("nextAttempt"),
            leaseUntil: doc.get("leaseUntil"),
            lastError: doc.get("lastError"),
            checkedRevision: doc.get("checkedRevision"),
            checkedReports: doc.get("checkedReports"),
            expiresAt: doc.get("expiresAt"),
          }));
          this.schedule();
        },
        (error) => {
          this.connected = false;
          this.report(
            `Job listener disconnected; reconnecting in 30 seconds: ${error.message}`,
          );
          this.unsubscribe?.();
          if (!this.stopped) {
            clearTimeout(this.timer);
            this.reconnectTimer = setTimeout(() => this.start(), 30_000);
          }
        },
      );
  }

  private pauseUntil() {
    if (this.worker.pausedUntil === undefined) return 0;
    let pause = this.worker.pausedUntil;
    for (const job of this.jobs)
      if (isOpenAIPaused(job.lastError))
        pause = Math.max(pause, job.nextAttempt);
    return pause;
  }

  private due(job: ScheduledJob, pause: number) {
    if (this.worker.canRun?.(job) === false) return Infinity;
    if (
      this.collection === "spinJobs" &&
      job.state !== "ready" &&
      job.expiresAt !== undefined &&
      job.expiresAt <= Date.now()
    )
      return job.leaseUntil;
    return Math.max(
      job.nextAttempt,
      job.leaseUntil,
      job.state === "ready" ? 0 : pause,
    );
  }

  schedule() {
    if (this.stopped || !this.connected || this.running) return;
    clearTimeout(this.timer);
    if (!this.jobs.length) return;
    const pause = this.pauseUntil();
    const next = Math.max(
      this.retryAt,
      Math.min(...this.jobs.map((job) => this.due(job, pause))),
    );
    if (!Number.isFinite(next)) return;
    this.timer = setTimeout(
      () => this.run(),
      Math.min(2_147_483_647, Math.max(0, next - Date.now())),
    );
  }

  private run() {
    const pause = this.pauseUntil();
    const due = this.jobs.filter((job) => this.due(job, pause) <= Date.now());
    if (this.collection !== "pushJobs")
      due.sort(
        (left, right) =>
          Number(right.state === "ready") - Number(left.state === "ready"),
      );
    const ids = due.map((job) => job.id);
    this.running = this.worker
      .run(ids)
      .then(
        () => {
          this.retryAt = 0;
          this.report(null);
        },
        () => {
          this.retryAt = Date.now() + 15_000;
          this.report(
            "Job processing failed; retrying without discarding pending results",
          );
        },
      )
      .finally(() => {
        this.running = undefined;
        this.schedule();
      });
  }

  async stop() {
    this.stopped = true;
    this.unsubscribe?.();
    clearTimeout(this.timer);
    clearTimeout(this.reconnectTimer);
    await this.running;
  }
}

export class FirestoreJobsProcessor {
  private queues: JobQueue[];
  private spin?: SpinSync;
  private spinLive?: SpinLive;
  private seed?: Promise<void>;
  private seedTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private matching?: SpinMatching;

  constructor(
    db: Firestore,
    options: ProcessorOptions = {},
    private users = new FirestoreUsers(db),
  ) {
    const push = new PushDelivery(db, fetch, options.expoAccessToken, users);
    const location = new LocationExtraction(
      db,
      options.openaiApiKey,
      options.model,
    );
    this.queues = [
      new JobQueue(db, "pushJobs", push),
      new JobQueue(db, "locationJobs", location),
    ];
    if (!options.spinRssUrl) return;

    const spin: SpinSync = new SpinSync(
      db,
      options.spinRssUrl,
      () => queue.schedule(),
      options.spinCachePath ?? "./data/spin-candidates.json",
      fetch,
      (id) => matching.review(id),
    );
    const matching = new SpinMatching(
      db,
      spin,
      options.openaiApiKey,
      options.model,
    );
    const queue = new JobQueue(db, "spinJobs", matching);
    this.spin = spin;
    this.matching = matching;
    this.queues.push(queue);
    if (options.spinGroupId !== undefined)
      this.spinLive = new SpinLive(
        options.spinGroupId,
        (id) => spin.notify(id),
        () => spin.recover(),
      );
  }

  start() {
    void this.users.ready().catch(() => {});
    for (const queue of this.queues) queue.start();
    this.spin?.start();
    this.spinLive?.start();
    this.seedRecentMessages();
  }

  private seedRecentMessages() {
    if (this.stopped || !this.matching) return;
    this.seed = this.matching.seed().catch(() => {
      if (!this.stopped)
        this.seedTimer = setTimeout(() => this.seedRecentMessages(), 30_000);
    });
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.seedTimer);
    this.spinLive?.stop();
    this.users.stop();
    await Promise.all([
      ...this.queues.map((queue) => queue.stop()),
      this.spin?.stop(),
      this.seed,
    ]);
  }
}
