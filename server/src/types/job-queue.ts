export enum JobQueue {
  PUSH = "pushJobs",
  EVENT = "eventJobs",
}

export type QueuedJob<T> = T & { id: string };

export interface ScheduledJob {
  id: string;
  at: number;
}

export interface JobWorker<T> {
  run(id: string): Promise<void>;
  next(jobs: QueuedJob<T>[]): ScheduledJob | undefined;
}
