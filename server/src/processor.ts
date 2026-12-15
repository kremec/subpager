import type { Firestore } from "firebase-admin/firestore";
import { PushDelivery } from "./notifications/delivery";
import { EventJobs, type EventJob } from "./event-jobs";
import { createErrorReporter, logInfo } from "./log";
import { isOpenAIPaused } from "./openai";
import type { FirestoreUsers } from "./users";
import { SpinSync } from "./spin/sync";
import { SpinLive } from "./spin/live";

export interface ProcessorOptions {
  openaiApiKey?: string;
  expoAccessToken?: string;
  spinRssUrl?: string;
  spinCachePath?: string;
  spinGroupId?: number;
}

type ScheduledJob = { id: string } & (
  | EventJob
  | { nextAttempt: number; leaseUntil: number; lastError?: string }
);

// One listener and one due timer per queue. No periodic Firestore reads.
class JobQueue {
  private jobs: ScheduledJob[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private unsubscribe: (() => void) | undefined;
  private stopped = false;
  private connected = false;
  private retry?: { id: string; at: number };
  private report: ReturnType<typeof createErrorReporter>;

  constructor(
    private db: Firestore,
    private collection: "pushJobs" | "eventJobs",
    private worker: EventJobs | PushDelivery,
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
          this.jobs = snapshot.docs.map(
            (doc) =>
              ({
                ...doc.data(),
                id: doc.id,
              }) as ScheduledJob,
          );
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

  schedule() {
    if (this.stopped || !this.connected || this.running) return;
    clearTimeout(this.timer);
    const next = this.retry ?? this.nextJob();
    if (!next) return;
    const delay = Math.max(0, next.at - Date.now());
    this.timer = setTimeout(
      () => this.run(next.id),
      Math.min(2_147_483_647, delay),
    );
  }

  private nextJob() {
    let pause = 0;
    if (this.worker instanceof EventJobs) {
      for (const job of this.jobs) {
        if (isOpenAIPaused(job.lastError))
          pause = Math.max(pause, job.nextAttempt);
      }
    }
    let next: { id: string; at: number } | undefined;
    for (const job of this.jobs) {
      let at = Math.max(job.nextAttempt, pause);
      if (this.worker instanceof EventJobs && "state" in job) {
        if (!this.worker.canRun(job)) at = Infinity;
        if (job.state !== "location") at = Math.min(at, job.expiresAt);
        // Extract locations before rechecking SPIN matches.
        else if (Math.max(at, job.leaseUntil) <= Date.now())
          return { id: job.id, at };
      }
      at = Math.max(at, job.leaseUntil);
      if (at < (next?.at ?? Infinity)) next = { id: job.id, at };
    }
    return next;
  }

  private run(id: string) {
    this.running = this.worker
      .run(id)
      .then(
        () => {
          this.retry = undefined;
          this.report(null);
        },
        (error) => {
          this.retry = { id, at: Date.now() + 15_000 };
          this.report(error instanceof Error ? error.message : String(error));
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
  constructor(
    db: Firestore,
    options: ProcessorOptions,
    private users: FirestoreUsers,
  ) {
    const push = new PushDelivery(db, users, options.expoAccessToken);
    this.queues = [new JobQueue(db, "pushJobs", push)];
    if (options.spinRssUrl) {
      const spin = new SpinSync(
        db,
        options.spinRssUrl,
        () => events.schedule(),
        options.spinCachePath ?? "./data/spin-candidates.json",
      );
      this.spin = spin;
      if (options.spinGroupId !== undefined)
        this.spinLive = new SpinLive(
          options.spinGroupId,
          (id) => spin.notify(id),
          () => spin.recover(),
        );
    }
    const events = new JobQueue(
      db,
      "eventJobs",
      new EventJobs(db, this.spin, options.openaiApiKey),
    );
    this.queues.push(events);
  }

  start() {
    void this.users.ready().catch(() => {});
    for (const queue of this.queues) queue.start();
    this.spin?.start();
    this.spinLive?.start();
  }

  async stop() {
    this.spinLive?.stop();
    this.users.stop();
    await Promise.all([
      ...this.queues.map((queue) => queue.stop()),
      this.spin?.stop(),
    ]);
  }
}
