import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { now, pushFixture, TestFirestore } from "../test/jobs";
import { PushDelivery } from "./notifications/delivery";
import { FirestoreJobsProcessor } from "./processor";

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(now);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("an idle listener logs recovery on its first reconnected snapshot without repeating connection logs", async () => {
  const store = new TestFirestore();
  const info = spyOn(console, "log").mockImplementation(() => {});
  const errors = spyOn(console, "error").mockImplementation(() => {});
  const run = spyOn(PushDelivery.prototype, "run").mockResolvedValue();
  const worker = new FirestoreJobsProcessor(store.db);
  try {
    worker.start();
    const listener = store.listeners.find(
      (candidate) => candidate.name === "pushJobs",
    )!;
    listener.error(new Error("Index is not ready"));
    expect(errors.mock.calls[0]![0]).toContain("Index is not ready");
    expect(info).not.toHaveBeenCalled();
    jest.advanceTimersByTime(30_000);
    const connected = store.listeners.at(-1)!;
    expect(connected.name).toBe("pushJobs");
    connected.next({ docs: [] });
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining("pushJobs recovered"),
    );
    info.mockClear();
    connected.next({ docs: [] });
    expect(info).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  } finally {
    await worker.stop();
  }
});

test("listener reconnect survives an in-flight job finishing", async () => {
  const store = new TestFirestore();
  pushFixture(store);
  const blocked = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async () => {
        entered.resolve();
        await blocked.promise;
        return Response.json({ data: [{ status: "ok", id: "ticket" }] });
      },
      { preconnect: () => {} },
    ),
  );
  const worker = new FirestoreJobsProcessor(store.db);
  try {
    worker.start();
    const listener = store.listeners.find(
      (candidate) => candidate.name === "pushJobs",
    )!;
    listener.next({
      docs: [store.snapshot({ id: "push", path: "pushJobs/push" })],
    });
    jest.advanceTimersByTime(0);
    await entered.promise;
    listener.error(new Error("Job listener disconnected"));
    blocked.resolve();
    await new Promise<void>((resolve) => process.nextTick(resolve));
    expect(store.docs.get("pushJobs/push")?.state).toBe("receipt");
    jest.advanceTimersByTime(30_000);
    const reconnected = store.listeners.at(-1)!;
    expect(reconnected.name).toBe("pushJobs");
    expect(reconnected).not.toBe(listener);
    reconnected.next({ docs: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    blocked.resolve();
    await worker.stop();
  }
});
