import type { Firestore } from "firebase-admin/firestore";
import { PushDelivery, type PushJob } from "./notifications/delivery";
import { EventJobs, type EventJob } from "./event-jobs";
import { createErrorReporter, logInfo } from "./log";
import type { FirestoreUsers } from "./users";
import { SpinSync } from "./spin/sync";
import { SpinLive } from "./spin/live";

export interface ProcessorOptions {
  openaiApiKey?: string;
  expoAccessToken?: string;
  spinRssUrl?: string;
  spinCachePath: string;
  spinGroupId?: number;
}

// One listener and one due timer per queue. No periodic Firestore reads.
class JobQueue<T> {
  private jobs: (T & { id: string })[] = [];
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
    private worker: {
      run(id: string): Promise<void>;
      next(
        jobs: (T & { id: string })[],
      ): { id: string; at: number } | undefined;
    },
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
            ...(doc.data() as T),
            id: doc.id,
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

  schedule() {
    if (this.stopped || !this.connected || this.running) return;
    clearTimeout(this.timer);
    const next = this.retry ?? this.worker.next(this.jobs);
    if (!next) return;
    const delay = Math.max(0, next.at - Date.now());
    this.timer = setTimeout(
      () => this.run(next.id),
      Math.min(2_147_483_647, delay),
    );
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
  private queues: (JobQueue<EventJob> | JobQueue<PushJob>)[];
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
        options.spinCachePath,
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
