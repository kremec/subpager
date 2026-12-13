import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { locationFixture, now, TestFirestore } from "../../test/jobs";
import { LocationExtraction } from "./index";

beforeEach(() => setSystemTime(now));
afterEach(() => setSystemTime());

const openAIResult = (
  location: string | null = "ŠOLI GOLO",
  address: string | null = null,
) =>
  Response.json({
    status: "completed",
    output: [
      {
        content: [
          { type: "output_text", text: JSON.stringify({ location, address }) },
        ],
      },
    ],
  });

test("an invented location is retried rather than published", async () => {
  const store = new TestFirestore();
  locationFixture(store);
  await new LocationExtraction(store.db, "test-key", undefined, async () =>
    openAIResult("invented address"),
  ).run(["location"]);
  expect(store.docs.get("locationJobs/location")).toMatchObject({
    state: "pending",
    failures: 1,
    leaseUntil: 0,
  });
  expect(store.docs.get("messages/location")).not.toHaveProperty("location");
});

test("yields after one paid request instead of draining a shutdown backlog", async () => {
  const store = new TestFirestore();
  locationFixture(store, "one");
  locationFixture(store, "two");
  let requests = 0;
  await new LocationExtraction(store.db, "test-key", undefined, async () => {
    requests++;
    return openAIResult(null);
  }).run(["one", "two"]);
  expect(requests).toBe(1);
  expect(store.docs.get("locationJobs/one")).toMatchObject({
    state: "ready",
    result: null,
  });
  expect(store.docs.get("locationJobs/two")?.attempts).toBe(0);
});

test("paid result survives persistence failure and enriches only the original without more inference", async () => {
  const store = new TestFirestore();
  locationFixture(store, "location", { content: "GORI V ŠOLI GOLO 5." });
  store.put("messages/repeat", { duplicateOf: "location", deleted: true });
  let requests = 0;
  const worker = new LocationExtraction(
    store.db,
    "test-key",
    undefined,
    async () => {
      requests++;
      return openAIResult("ŠOLI GOLO 5", "GOLO 5");
    },
  );
  store.rejectWrite = (_path, patch) => patch.state === "ready";
  await expect(worker.run(["location"])).rejects.toThrow("write outage");
  store.rejectWrite = undefined;
  await worker.run(["location"]);
  expect(requests).toBe(1);
  expect(store.docs.get("messages/location")?.location).toBe("ŠOLI GOLO 5");
  expect(store.docs.get("messages/location")?.locationAddress).toBe("GOLO 5");
  expect(store.docs.get("messages/repeat")).toEqual({
    duplicateOf: "location",
    deleted: true,
  });
  expect(store.docs.has("locationJobs/location")).toBe(false);
});

test("persisted ready result publishes after restart even while inference is paused", async () => {
  const store = new TestFirestore();
  locationFixture(store, "ready", { state: "ready", result: null });
  locationFixture(store, "pending");
  let requests = 0;
  const worker = new LocationExtraction(
    store.db,
    "test-key",
    undefined,
    async () => {
      requests++;
      return openAIResult();
    },
  );
  worker.pausedUntil = now + 3_600_000;
  await worker.run(["pending", "ready"]);
  expect(requests).toBe(0);
  expect(store.docs.get("messages/ready")?.location).toBeNull();
  expect(store.docs.get("messages/ready")?.locationAddress).toBeNull();
  expect(store.docs.get("locationJobs/pending")?.state).toBe("pending");
});

test.each(["pending", "ready"] as const)(
  "deleted messages discard %s location jobs without inference or enrichment",
  async (state) => {
    const store = new TestFirestore();
    locationFixture(store, "location", { state, result: "ŠOLI GOLO" });
    const original = {
      ...store.docs.get("messages/location"),
      deleted: true,
    };
    store.put("messages/location", original);
    let requests = 0;
    await new LocationExtraction(store.db, "test-key", undefined, async () => {
      requests++;
      return openAIResult();
    }).run(["location"]);
    expect(requests).toBe(0);
    expect(store.docs.get("messages/location")).toEqual(original);
    expect(store.docs.has("locationJobs/location")).toBe(false);
  },
);

test("quota pause is durable and does not consume ordinary failure budget", async () => {
  const store = new TestFirestore();
  locationFixture(store, "location", { failures: 4 });
  const worker = new LocationExtraction(
    store.db,
    "test-key",
    undefined,
    async () => new Response("", { status: 429 }),
  );
  await worker.run(["location"]);
  expect(store.docs.get("locationJobs/location")).toMatchObject({
    active: true,
    state: "pending",
    failures: 4,
    nextAttempt: now + 3_600_000,
    leaseUntil: 0,
    lastError: "OpenAI HTTP 429",
  });
  expect(worker.pausedUntil).toBe(now + 3_600_000);
});

test("expired inference lease counts as failure instead of repeatedly billing", async () => {
  const store = new TestFirestore();
  locationFixture(store, "crashed", {
    failures: 4,
    attempts: 5,
    leaseUntil: now - 1,
  });
  let requests = 0;
  await new LocationExtraction(store.db, "test-key", undefined, async () => {
    requests++;
    return openAIResult();
  }).run(["crashed"]);
  expect(requests).toBe(0);
  expect(store.docs.get("locationJobs/crashed")).toMatchObject({
    active: false,
    state: "failed",
    failures: 5,
  });
});
