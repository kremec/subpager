import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { locationFixture, now, TestFirestore } from "../../test/jobs";
import { LocationExtraction } from "../location";
import type { SpinEvent } from "./feed";
import {
  SPIN_MATCHING_HORIZON,
  SpinMatching,
  unlinkSpinEvent,
  type SpinJob,
} from "./index";
import { SpinSync } from "./sync";

beforeEach(() => setSystemTime(now));
afterEach(() => setSystemTime());

const spinEvent: SpinEvent = {
  id: "472470",
  title: "Požar, eksplozija",
  description:
    "Ob 14.27 je na Golem zagorela ograja. Gasilci so požar pogasili.",
  eventAt: new Date(now - 120_000).toISOString(),
  municipality: "Ig",
};

function spinFixture(store: TestFirestore, overrides: Partial<SpinJob> = {}) {
  const job: SpinJob = {
    active: true,
    state: "pending",
    expiresAt: now + SPIN_MATCHING_HORIZON,
    nextAttempt: now,
    attempts: 0,
    failures: 0,
    leaseUntil: 0,
    ...overrides,
  };
  store.put("spinJobs/spin", { ...job });
  store.put("messages/spin", {
    content: "GORI OGRAJA PRED HIŠO - GOLO 40",
    receptions: [{ ric: 790241, time: new Date(now).toISOString() }],
    updatedAt: Timestamp.fromMillis(now),
    type: "alpha",
    duplicateOf: null,
    location: "GOLO 40",
  });
}

function spinResponse(
  incidentId: string | null,
  addressIndex: number | null = null,
  currentLinkStatus = "absent",
) {
  return Response.json({
    status: "completed",
    output: [
      {
        content: [
          {
            type: "output_text",
            text: JSON.stringify({
              incidentId,
              addressIndex,
              currentLinkStatus,
            }),
          },
        ],
      },
    ],
  });
}

test("geocodes the extracted postal address, keeps full pager context, and retries empty lookups after catalog changes", async () => {
  const store = new TestFirestore();
  spinFixture(store);
  const location = "TRZIN  TRZIN  LJUBLJANSKA CESTA 15C";
  const content = `POŠKODBA KOLESARJA - ${location}`;
  store.put("messages/spin", {
    ...store.docs.get("messages/spin"),
    content,
    location,
    locationAddress: "LJUBLJANSKA CESTA 15C",
  });
  const catalog = {
    ready: true,
    revision: "r1",
    events: [{ ...spinEvent, title: "Prometna nesreča", description: "" }],
  };
  const queries: string[] = [];
  let requests = 0;
  const worker = new SpinMatching(
    store.db,
    catalog,
    "test-key",
    undefined,
    async (_url, options) => {
      const body = JSON.parse(options!.body as string) as {
        input: { content: string }[];
      };
      expect(JSON.parse(body.input[1]!.content).pager).toMatchObject({
        message: content,
        receivedAt: new Date(now).toISOString(),
        location,
      });
      requests++;
      return spinResponse(null);
    },
    async (query) => {
      queries.push(query);
      return queries.length === 1
        ? []
        : [
            {
              address: "Ljubljanska cesta, 15C, Trzin",
              latitude: 46.12,
              longitude: 14.56,
            },
          ];
    },
  );
  await worker.run(["spin"]);
  await worker.run(["spin"]);
  expect(queries).toEqual(["LJUBLJANSKA CESTA 15C"]);
  expect(requests).toBe(1);
  catalog.revision = "r2";
  catalog.events[0]!.title += " updated";
  await worker.run(["spin"]);
  expect(queries).toEqual(["LJUBLJANSKA CESTA 15C", "LJUBLJANSKA CESTA 15C"]);
  catalog.revision = "r3";
  catalog.events[0]!.title += " updated";
  await worker.run(["spin"]);
  expect(queries).toHaveLength(2);
  expect(requests).toBe(3);
});

test("seeding stores only matching state and skips messages at or beyond three days", async () => {
  const store = new TestFirestore();
  const message = {
    type: "alpha",
    content: "GORI OGRAJA PRED HIŠO - GOLO 40",
    duplicateOf: null,
  };
  for (const [id, age] of [
    ["recent", 60_000],
    ["boundary", SPIN_MATCHING_HORIZON],
    ["older", SPIN_MATCHING_HORIZON + 1],
  ] as const) {
    store.put(`messages/${id}`, {
      ...message,
      receptions: [
        { ric: 790242, time: new Date(now - 30 * 86_400_000).toISOString() },
        { ric: 790241, time: new Date(now - age).toISOString() },
      ],
      updatedAt: Timestamp.fromMillis(now),
    });
  }
  store.put("messages/deleted", {
    ...message,
    receptions: [{ ric: 790241, time: new Date(now).toISOString() }],
    updatedAt: Timestamp.fromMillis(now),
    deleted: true,
  });
  const worker = new SpinMatching(store.db, {
    ready: false,
    revision: "",
    events: [],
  });
  await worker.seed();
  expect(store.docs.get("spinJobs/recent")).toEqual({
    active: true,
    state: "pending",
    expiresAt: now - 60_000 + SPIN_MATCHING_HORIZON,
    nextAttempt: now,
    attempts: 0,
    failures: 0,
    leaseUntil: 0,
  });
  expect(store.docs.has("spinJobs/boundary")).toBe(false);
  expect(store.docs.has("spinJobs/older")).toBe(false);
  expect(store.docs.has("spinJobs/deleted")).toBe(false);
  await worker.seed();
  expect(store.docs.get("spinJobs/recent")?.attempts).toBe(0);
});

test.each(["pending", "ready"] as const)(
  "deleted messages discard %s SPIN jobs and are not reviewed or reenriched",
  async (state) => {
    const store = new TestFirestore();
    spinFixture(store, { state, result: spinEvent });
    const original = { ...store.docs.get("messages/spin"), deleted: true };
    store.put("messages/spin", original);
    let requests = 0;
    const worker = new SpinMatching(
      store.db,
      { ready: true, revision: "r1", events: [spinEvent] },
      "test-key",
      undefined,
      async () => {
        requests++;
        return spinResponse(spinEvent.id);
      },
    );
    await worker.run(["spin"]);
    expect(requests).toBe(0);
    expect(store.docs.get("messages/spin")).toEqual(original);
    expect(store.docs.has("spinJobs/spin")).toBe(false);
    expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(false);
    store.put("messages/spin", { ...original, spinEventId: spinEvent.id });
    await worker.review(spinEvent.id);
    expect(store.docs.has("spinJobs/spin")).toBe(false);
    expect(await unlinkSpinEvent(store.db, "spin")).toBe(false);
  },
);

test("a receiver without credentials leaves inference available for its peers", async () => {
  const store = new TestFirestore();
  locationFixture(store);
  spinFixture(store);
  await new LocationExtraction(store.db).run(["location"]);
  await new SpinMatching(store.db, {
    ready: true,
    revision: "r1",
    events: [spinEvent],
  }).run(["spin"]);
  expect(store.writes).toBe(0);
});

test("overlapping catalogs check only new evidence and a peer can publish the result", async () => {
  const store = new TestFirestore();
  spinFixture(store);
  const other = { ...spinEvent, id: "472472" };
  const east = { ready: true, revision: "both", events: [spinEvent, other] };
  const west = { ready: true, revision: "subset", events: [other] };
  let requests = 0;
  const worker = (catalog: typeof east) =>
    new SpinMatching(store.db, catalog, "test-key", undefined, async () => {
      requests++;
      return spinResponse(catalog.revision === "changed" ? other.id : null);
    });
  const a = worker(east);
  const b = worker(west);
  await a.run(["spin"]);
  await b.run(["spin"]);
  expect(requests).toBe(1);
  west.events = [{ ...other, description: "Updated incident report." }];
  west.revision = "changed";
  await b.run(["spin"]);
  await a.run(["spin"]);
  expect(requests).toBe(2);
  expect(store.docs.get("messages/spin")?.spinEventId).toBe(other.id);
  expect(store.docs.has("spinJobs/spin")).toBe(false);
});

test("unchanged waiting revisions skip inference and a changed report retries a null decision", async () => {
  const store = new TestFirestore();
  spinFixture(store);
  const catalog = { ready: true, revision: "r1", events: [spinEvent] };
  let requests = 0;
  const worker = new SpinMatching(
    store.db,
    catalog,
    "benchmark-key",
    undefined,
    async (_url, options) => {
      const body = JSON.parse(options!.body as string) as {
        model: string;
        store: boolean;
        input: { content: string }[];
        text: {
          format: {
            schema: {
              properties: { incidentId: { enum: (string | null)[] } };
            };
          };
        };
      };
      expect(body.model).toBe("gpt-6-luna");
      expect(body.store).toBe(false);
      expect(body.text.format.schema.properties.incidentId.enum).toEqual([
        spinEvent.id,
        null,
      ]);
      expect(JSON.parse(body.input[1]!.content).pager).toEqual({
        message: "GORI OGRAJA PRED HIŠO - GOLO 40",
        receivedAt: new Date(now).toISOString(),
        location: "GOLO 40",
      });
      requests++;
      return spinResponse(null);
    },
  );
  await worker.run(["spin"]);
  expect(store.docs.get("spinJobs/spin")).toMatchObject({
    state: "waiting",
    checkedRevision: "r1",
    leaseUntil: 0,
  });
  expect(store.docs.get("spinJobs/spin")).not.toHaveProperty("result");
  for (const field of ["messageId", "content", "receivedAt"])
    expect(store.docs.get("spinJobs/spin")).not.toHaveProperty(field);
  expect(
    worker.canRun(store.docs.get("spinJobs/spin") as unknown as SpinJob),
  ).toBe(false);
  await worker.run(["spin"]);
  expect(requests).toBe(1);
  catalog.revision = "r2";
  catalog.events = [{ ...spinEvent, description: "A revised public report." }];
  expect(
    worker.canRun(store.docs.get("spinJobs/spin") as unknown as SpinJob),
  ).toBe(true);
  await worker.run(["spin"]);
  expect(requests).toBe(2);
  expect(store.docs.get("spinJobs/spin")).toMatchObject({
    state: "waiting",
    checkedRevision: "r2",
  });
  expect(store.docs.get("messages/spin")?.spinEventId).toBeUndefined();
  expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(false);
});

test.each(["ready", "waiting"])(
  "paid %s results survive failed writes without another API call",
  async (state) => {
    const store = new TestFirestore();
    spinFixture(store);
    store.put("messages/repeat", {
      duplicateOf: "spin",
      deleted: true,
      content: "Repeated original pager",
    });
    const catalog = { ready: true, revision: "r1", events: [spinEvent] };
    let requests = 0;
    const worker = new SpinMatching(
      store.db,
      catalog,
      "benchmark-key",
      undefined,
      async () => {
        requests++;
        return spinResponse(state === "ready" ? spinEvent.id : null);
      },
    );
    store.rejectWrite = (_path, patch) => patch.state === state;
    await expect(worker.run(["spin"])).rejects.toThrow("write outage");
    expect(store.docs.get("messages/spin")?.spinEventId).toBeUndefined();
    store.rejectWrite = undefined;
    await worker.run(["spin"]);
    expect(requests).toBe(1);
    if (state === "ready") {
      expect(store.docs.get("messages/spin")?.spinEventId).toBe(spinEvent.id);
      expect(store.docs.get("messages/repeat")?.spinEventId).toBeUndefined();
      expect(store.docs.has("spinJobs/spin")).toBe(false);
    } else {
      expect(store.docs.get("spinJobs/spin")).toMatchObject({
        state: "waiting",
        checkedRevision: "r1",
      });
      expect(store.docs.get("spinJobs/spin")).not.toHaveProperty("result");
    }
  },
);

test("a persisted ready result publishes after restart during a quota pause and leaves archived repeats unchanged", async () => {
  const store = new TestFirestore();
  spinFixture(store, {
    state: "ready",
    result: spinEvent,
    checkedRevision: "r1",
  });
  store.put("messages/repeat", {
    duplicateOf: "spin",
    deleted: true,
    content: "Repeated original pager",
  });
  let requests = 0;
  const worker = new SpinMatching(
    store.db,
    { ready: false, revision: "", events: [] },
    "benchmark-key",
    undefined,
    async () => {
      requests++;
      return spinResponse(null);
    },
  );
  worker.pausedUntil = now + 3_600_000;
  store.rejectWrite = (path, patch) =>
    path === "messages/spin" && patch.spinEventId === spinEvent.id;
  await expect(worker.run(["spin"])).rejects.toThrow("write outage");
  expect(store.docs.get("messages/spin")?.spinEventId).toBeUndefined();
  expect(store.docs.get("messages/repeat")?.spinEventId).toBeUndefined();
  expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(false);
  expect(store.docs.has("spinJobs/spin")).toBe(true);
  store.rejectWrite = undefined;
  setSystemTime(now + SPIN_MATCHING_HORIZON + 60_000);
  await worker.run(["spin"]);
  expect(requests).toBe(0);
  expect(store.docs.get("messages/spin")?.spinEventId).toBe(spinEvent.id);
  expect(store.docs.get("messages/spin")?.updatedAt).toEqual(
    FieldValue.serverTimestamp(),
  );
  expect(store.docs.get("messages/repeat")).toEqual({
    duplicateOf: "spin",
    deleted: true,
    content: "Repeated original pager",
  });
  expect(store.docs.get("messages/spin")?.content).toBe(
    "GORI OGRAJA PRED HIŠO - GOLO 40",
  );
  expect(store.docs.get("messages/repeat")?.content).toBe(
    "Repeated original pager",
  );
  expect(store.docs.has("spinJobs/spin")).toBe(false);
  expect(store.docs.get(`spinEvents/${spinEvent.id}`)).toEqual({
    ...spinEvent,
    updatedAt: FieldValue.serverTimestamp(),
  });
});

test.each([true, false])(
  "a new paging batch publishes its paid result before reviewing the latest reception: matched=%s",
  async (matched) => {
    const latest = now + 4 * 60_000;
    setSystemTime(latest);
    const store = new TestFirestore();
    spinFixture(store, {
      state: "ready",
      ...(matched
        ? { result: spinEvent }
        : { reviewEventId: spinEvent.id, reviewStatus: "invalid" }),
      checkedRevision: "r1",
      expiresAt: latest + SPIN_MATCHING_HORIZON,
      reviewAfterPublish: true,
    });
    store.put("messages/spin", {
      ...store.docs.get("messages/spin"),
      ...(!matched ? { spinEventId: spinEvent.id } : {}),
      receptions: [
        { ric: 790241, time: new Date(now).toISOString() },
        { ric: 790242, time: new Date(latest).toISOString() },
      ],
    });
    if (!matched) store.put(`spinEvents/${spinEvent.id}`, { ...spinEvent });
    const latestEvent = {
      ...spinEvent,
      id: "472471",
      eventAt: new Date(latest - 120_000).toISOString(),
    };
    let requests = 0;
    const worker = new SpinMatching(
      store.db,
      { ready: true, revision: "r1", events: [spinEvent, latestEvent] },
      "test-key",
      undefined,
      async (_url, options) => {
        const input = JSON.parse(
          JSON.parse(options.body as string).input[1].content,
        );
        expect(input.pager.receivedAt).toBe(new Date(latest).toISOString());
        expect(input.currentLinkId).toBe(matched ? spinEvent.id : null);
        requests++;
        return spinResponse(
          latestEvent.id,
          null,
          matched ? "invalid" : "absent",
        );
      },
    );
    await worker.run(["spin"]);
    expect(requests).toBe(0);
    expect(store.docs.get("messages/spin")?.spinEventId).toBe(
      matched ? spinEvent.id : undefined,
    );
    expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(matched);
    expect(store.docs.get("spinJobs/spin")).toMatchObject({
      state: "pending",
      expiresAt: latest + SPIN_MATCHING_HORIZON,
      leaseUntil: 0,
      nextAttempt: latest,
    });
    expect(store.docs.get("spinJobs/spin")?.reviewEventId).toBe(
      matched ? spinEvent.id : undefined,
    );
    for (const field of [
      "result",
      "reviewStatus",
      "checkedRevision",
      "reviewAfterPublish",
    ])
      expect(store.docs.get("spinJobs/spin")).not.toHaveProperty(field);
    await worker.run(["spin"]);
    expect(requests).toBe(1);
    await worker.run(["spin"]);
    expect(requests).toBe(1);
    expect(store.docs.get("messages/spin")?.spinEventId).toBe(latestEvent.id);
    expect(store.docs.has("spinJobs/spin")).toBe(false);
  },
);

test("retrying a paid result with a lost acknowledgement retains a newer paging review", async () => {
  const store = new TestFirestore();
  spinFixture(store);
  let requests = 0;
  const worker = new SpinMatching(
    store.db,
    { ready: true, revision: "r1", events: [spinEvent] },
    "test-key",
    undefined,
    async () => {
      requests++;
      store.loseAcknowledgement = true;
      return spinResponse(spinEvent.id);
    },
  );
  await expect(worker.run(["spin"])).rejects.toThrow("acknowledgement lost");
  expect(store.docs.get("spinJobs/spin")).toMatchObject({
    state: "ready",
    result: spinEvent,
  });
  store.loseAcknowledgement = false;
  const latest = now + 4 * 60_000;
  setSystemTime(latest);
  store.put("messages/spin", {
    ...store.docs.get("messages/spin"),
    receptions: [
      { ric: 790241, time: new Date(now).toISOString() },
      { ric: 790242, time: new Date(latest).toISOString() },
    ],
  });
  store.put("spinJobs/spin", {
    ...store.docs.get("spinJobs/spin"),
    expiresAt: latest + SPIN_MATCHING_HORIZON,
    reviewAfterPublish: true,
  });
  await worker.run(["spin"]);
  expect(requests).toBe(1);
  expect(store.docs.get("messages/spin")?.spinEventId).toBe(spinEvent.id);
  expect(store.docs.get("spinJobs/spin")).toMatchObject({
    state: "pending",
    reviewEventId: spinEvent.id,
    expiresAt: latest + SPIN_MATCHING_HORIZON,
    leaseUntil: 0,
  });
  expect(store.docs.get("spinJobs/spin")).not.toHaveProperty(
    "reviewAfterPublish",
  );
  expect(store.docs.get("spinJobs/spin")).not.toHaveProperty("result");
});

test("a positive decision retains its public report and creates it only when publishing a pager link", async () => {
  const store = new TestFirestore();
  spinFixture(store);
  const candidate = { ...spinEvent, nextDetailAt: now, rssRevision: "rss" };
  const catalog = { ready: true, revision: "r1", events: [candidate] };
  let requests = 0;
  const worker = new SpinMatching(
    store.db,
    catalog,
    "benchmark-key",
    undefined,
    async () => {
      requests++;
      return spinResponse(spinEvent.id);
    },
  );
  await worker.run(["spin"]);
  expect(store.docs.get("spinJobs/spin")?.result).toEqual(spinEvent);
  expect(store.docs.get("messages/spin")?.spinEventId).toBeUndefined();
  expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(false);
  catalog.events = [];
  await new SpinMatching(store.db, catalog).run(["spin"]);
  expect(requests).toBe(1);
  expect(store.docs.get(`spinEvents/${spinEvent.id}`)).toEqual({
    ...spinEvent,
    updatedAt: FieldValue.serverTimestamp(),
  });
  expect(store.docs.get("messages/spin")?.spinEventId).toBe(spinEvent.id);
  expect(store.docs.has("spinJobs/spin")).toBe(false);
});

test("publishing another pager link preserves an existing newer report", async () => {
  const store = new TestFirestore();
  spinFixture(store, { state: "ready", result: spinEvent });
  const newer = { ...spinEvent, description: "Updated public report." };
  store.put(`spinEvents/${spinEvent.id}`, newer);
  await new SpinMatching(store.db, {
    ready: false,
    revision: "",
    events: [],
  }).run(["spin"]);
  expect(store.docs.get(`spinEvents/${spinEvent.id}`)).toEqual(newer);
  expect(store.docs.get("messages/spin")?.spinEventId).toBe(spinEvent.id);
});

test.each(["missing", "linked"])(
  "a %s pager never creates an orphan report from a persisted ready result",
  async (state) => {
    const store = new TestFirestore();
    spinFixture(store, { state: "ready", result: spinEvent });
    if (state === "missing") store.docs.delete("messages/spin");
    else
      store.put("messages/spin", {
        ...store.docs.get("messages/spin"),
        spinEventId: "another-event",
      });
    await new SpinMatching(store.db, {
      ready: false,
      revision: "",
      events: [],
    }).run(["spin"]);
    expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(false);
    expect(store.docs.has("spinJobs/spin")).toBe(false);
  },
);

test("unmatched jobs expire after three days without inference during a quota pause before the feed is ready", async () => {
  const store = new TestFirestore();
  spinFixture(store, { nextAttempt: now + 4 * 86_400_000 });
  setSystemTime(now + SPIN_MATCHING_HORIZON);
  let requests = 0;
  const worker = new SpinMatching(
    store.db,
    { ready: false, revision: "", events: [] },
    "benchmark-key",
    undefined,
    async () => {
      requests++;
      return spinResponse(null);
    },
  );
  worker.pausedUntil = now + 4 * 86_400_000;
  expect(
    worker.canRun(store.docs.get("spinJobs/spin") as unknown as SpinJob),
  ).toBe(true);
  await worker.run(["spin"]);
  expect(requests).toBe(0);
  expect(store.docs.has("spinJobs/spin")).toBe(false);
});

test("a report revision before provisional publication requires a fresh decision before linking", async () => {
  const store = new TestFirestore();
  spinFixture(store);
  store.put("messages/spin", {
    ...store.docs.get("messages/spin"),
    receptions: [
      {
        ric: 790241,
        unitName: "Gasilska brigada Ljubljana",
        time: new Date(now - 30 * 86_400_000).toISOString(),
      },
      {
        ric: 790242,
        unitName: "PGD Golo",
        time: new Date(now - 60_000).toISOString(),
      },
      {
        ric: 790241,
        unitName: "Gasilska brigada Ljubljana",
        time: new Date(now).toISOString(),
      },
    ],
  });
  store.put("messages/repeat", { duplicateOf: "spin" });
  const partial = {
    ...spinEvent,
    description: "Ig",
    latitude: 45.909,
    longitude: 14.549,
  };
  const catalog = { ready: true, revision: "r1", events: [partial] };
  let requests = 0;
  const worker = new SpinMatching(
    store.db,
    catalog,
    "test-key",
    undefined,
    async (_url, options) => {
      const input = JSON.parse(
        JSON.parse(options.body as string).input[1].content,
      );
      expect(input.pager.unitName).toBe("Gasilska brigada Ljubljana, PGD Golo");
      expect(input.pager.receivedAt).toBe(new Date(now).toISOString());
      requests++;
      return requests === 1
        ? spinResponse(partial.id, 0)
        : spinResponse(spinEvent.id);
    },
    async () => [
      { address: "Golo, 40, Ig", latitude: 45.909, longitude: 14.549 },
    ],
  );
  await worker.run(["spin"]);
  expect(store.docs.has(`spinEvents/${partial.id}`)).toBe(false);
  store.put("spinJobs/spin", {
    ...store.docs.get("spinJobs/spin"),
    reviewAfterPublish: true,
  });
  catalog.revision = "r2";
  catalog.events = [{ ...partial, description: spinEvent.description }];
  await worker.run(["spin"]);
  for (const id of ["spin", "repeat"])
    expect(store.docs.get(`messages/${id}`)?.spinEventId).toBeUndefined();
  expect(store.docs.has(`spinEvents/${partial.id}`)).toBe(false);
  expect(store.docs.get("spinJobs/spin")).toMatchObject({
    state: "waiting",
    checkedRevision: "r1",
    leaseUntil: 0,
  });
  expect(store.docs.get("spinJobs/spin")).not.toHaveProperty("result");
  expect(store.docs.get("spinJobs/spin")).not.toHaveProperty("reviewEventId");
  expect(
    worker.canRun(store.docs.get("spinJobs/spin") as unknown as SpinJob),
  ).toBe(true);
  await worker.run(["spin"]);
  expect(store.docs.get("spinJobs/spin")).not.toHaveProperty(
    "reviewAfterPublish",
  );
  await worker.run(["spin"]);
  expect(requests).toBe(2);
  expect(store.docs.get("messages/spin")?.spinMatchStatus).toBe("confirmed");
  expect(store.docs.get("messages/repeat")?.spinMatchStatus).toBeUndefined();
  expect(store.docs.get(`spinEvents/${partial.id}`)?.description).toBe(
    spinEvent.description,
  );
  expect(store.docs.has("spinJobs/spin")).toBe(false);
});

test.each([false, true])(
  "an invalid reviewed link rematches atomically and preserves a shared report: %s",
  async (shared) => {
    const store = new TestFirestore();
    const oldId = "472568";
    spinFixture(store, { reviewEventId: oldId });
    store.put("messages/spin", {
      ...store.docs.get("messages/spin"),
      spinEventId: oldId,
      spinMatchStatus: "provisional",
    });
    store.put("messages/repeat", {
      duplicateOf: "spin",
      deleted: true,
      spinEventId: oldId,
    });
    store.put("messages/deleted-unit", { deleted: true, spinEventId: oldId });
    const old = {
      ...spinEvent,
      id: oldId,
      description: "Unrelated fire in another town",
    };
    store.put(`spinEvents/${oldId}`, old);
    if (shared) store.put("messages/another-unit", { spinEventId: oldId });
    const worker = new SpinMatching(
      store.db,
      { ready: true, revision: "r2", events: [old, spinEvent] },
      "test-key",
      undefined,
      async () => spinResponse(spinEvent.id, null, "invalid"),
    );
    await worker.run(["spin"]);
    expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(false);
    await worker.run(["spin"]);
    expect(store.docs.get("messages/spin")).toMatchObject({
      spinEventId: spinEvent.id,
      spinMatchStatus: "confirmed",
      spinRejectedEventIds: [oldId],
    });
    expect(store.docs.get("messages/repeat")).toEqual({
      duplicateOf: "spin",
      deleted: true,
      spinEventId: oldId,
    });
    expect(store.docs.has(`spinEvents/${oldId}`)).toBe(shared);
    if (shared)
      expect(store.docs.get("messages/another-unit")?.spinEventId).toBe(oldId);
    expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(true);
    expect(store.docs.has("spinJobs/spin")).toBe(false);
  },
);

test("a missing source preserves a provisional link and does not create a replacement", async () => {
  const store = new TestFirestore();
  const missingId = "472584";
  spinFixture(store, { reviewEventId: missingId });
  store.put("messages/spin", {
    ...store.docs.get("messages/spin"),
    spinEventId: missingId,
    spinMatchStatus: "provisional",
  });
  store.put(`spinEvents/${missingId}`, { ...spinEvent, id: missingId });
  const worker = new SpinMatching(
    store.db,
    { ready: true, revision: "r2", events: [spinEvent] },
    "test-key",
    undefined,
    async () => spinResponse(null, null, "invalid"),
  );
  await worker.run(["spin"]);
  expect(store.docs.get("messages/spin")?.spinEventId).toBe(missingId);
  expect(store.docs.has(`spinEvents/${missingId}`)).toBe(true);
  expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(false);
  expect(store.docs.get("spinJobs/spin")).toMatchObject({
    state: "waiting",
    reviewStatus: "uncertain",
  });
});

test("an in-flight review cannot restore a manually rejected SPIN link", async () => {
  const store = new TestFirestore();
  spinFixture(store, { reviewEventId: spinEvent.id });
  store.put("messages/spin", {
    ...store.docs.get("messages/spin"),
    spinEventId: spinEvent.id,
  });
  store.put(`spinEvents/${spinEvent.id}`, { ...spinEvent });
  const catalog = { ready: true, revision: "r1", events: [spinEvent] };
  const peer = new SpinMatching(
    store.db,
    catalog,
    "test-key",
    undefined,
    async () => spinResponse(null),
  );
  const worker = new SpinMatching(
    store.db,
    catalog,
    "test-key",
    undefined,
    async () => {
      await unlinkSpinEvent(store.db, "spin");
      await peer.run(["spin"]);
      return spinResponse(spinEvent.id, null, "valid");
    },
  );
  await worker.run(["spin"]);
  await worker.run(["spin"]);
  expect(store.docs.get("messages/spin")?.spinEventId).toBeUndefined();
  expect(store.docs.get("messages/spin")?.spinRejectedEventIds).toEqual([
    spinEvent.id,
  ]);
});

test("manual unlinking an event rejects its original pair, preserves other units and excludes the rejected incident from rematching", async () => {
  const store = new TestFirestore();
  spinFixture(store, { state: "ready", result: spinEvent });
  store.put("messages/spin", {
    ...store.docs.get("messages/spin"),
    spinEventId: spinEvent.id,
    spinMatchStatus: "confirmed",
  });
  store.put("messages/repeat", {
    duplicateOf: "spin",
    deleted: true,
    spinEventId: spinEvent.id,
  });
  store.put("messages/another-unit", { spinEventId: spinEvent.id });
  store.put(`spinEvents/${spinEvent.id}`, { ...spinEvent });
  expect(await unlinkSpinEvent(store.db, "repeat")).toBe(false);
  expect(await unlinkSpinEvent(store.db, "spin")).toBe(true);
  expect(store.docs.get("messages/spin")?.spinEventId).toBeUndefined();
  expect(store.docs.get("messages/spin")?.spinMatchStatus).toBeUndefined();
  expect(store.docs.get("messages/spin")?.spinRejectedEventIds).toEqual([
    spinEvent.id,
  ]);
  expect(store.docs.get("messages/repeat")).toEqual({
    duplicateOf: "spin",
    deleted: true,
    spinEventId: spinEvent.id,
  });
  expect(store.docs.get("messages/another-unit")?.spinEventId).toBe(
    spinEvent.id,
  );
  expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(true);
  expect(store.docs.get("spinJobs/spin")).not.toHaveProperty("result");
  const alternative = { ...spinEvent, id: "472222" };
  const worker = new SpinMatching(
    store.db,
    { ready: true, revision: "r2", events: [spinEvent, alternative] },
    "test-key",
    undefined,
    async (_url, options) => {
      const input = JSON.parse(
        JSON.parse(options.body as string).input[1].content,
      );
      expect(input.currentLinkId).toBeNull();
      expect(input.incidents.map((event: SpinEvent) => event.id)).toEqual([
        alternative.id,
      ]);
      return spinResponse(alternative.id);
    },
  );
  await worker.run(["spin"]);
  await worker.run(["spin"]);
  expect(store.docs.get("messages/spin")?.spinEventId).toBe(alternative.id);
  expect(store.docs.get("messages/repeat")?.spinEventId).toBe(spinEvent.id);
  expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(true);
});

test("invalid evidence without a replacement unlinks the original, ignores archived links and retains a rematch job", async () => {
  const store = new TestFirestore();
  spinFixture(store, { reviewEventId: spinEvent.id });
  store.put("messages/spin", {
    ...store.docs.get("messages/spin"),
    spinEventId: spinEvent.id,
  });
  store.put("messages/repeat", {
    duplicateOf: "spin",
    deleted: true,
    spinEventId: spinEvent.id,
  });
  store.put(`spinEvents/${spinEvent.id}`, { ...spinEvent });
  const worker = new SpinMatching(
    store.db,
    { ready: true, revision: "r2", events: [spinEvent] },
    "test-key",
    undefined,
    async () => spinResponse(null, null, "invalid"),
  );
  await worker.run(["spin"]);
  await worker.run(["spin"]);
  expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(false);
  expect(store.docs.get("messages/spin")?.spinEventId).toBeUndefined();
  expect(store.docs.get("messages/spin")?.spinRejectedEventIds).toEqual([
    spinEvent.id,
  ]);
  expect(store.docs.get("messages/repeat")).toEqual({
    duplicateOf: "spin",
    deleted: true,
    spinEventId: spinEvent.id,
  });
  expect(store.docs.get("spinJobs/spin")).toMatchObject({
    state: "pending",
    leaseUntil: 0,
  });
  expect(store.docs.get("spinJobs/spin")).not.toHaveProperty("reviewEventId");
});

test("SPIN waits for a pending location and makes one paid call with the published address", async () => {
  const store = new TestFirestore();
  spinFixture(store);
  const message = { ...store.docs.get("messages/spin") };
  delete message.location;
  locationFixture(store, "spin", {
    state: "ready",
    content: message.content as string,
    result: "GOLO 40",
    address: "GOLO 40",
  });
  store.put("messages/spin", message);
  const calls: string[] = [];
  const worker = new SpinMatching(
    store.db,
    { ready: true, revision: "r1", events: [spinEvent] },
    "test-key",
    undefined,
    async (_url, options) => {
      calls.push(
        JSON.parse(JSON.parse(options.body as string).input[1].content).pager
          .location,
      );
      return spinResponse(spinEvent.id);
    },
  );
  await worker.run(["spin"]);
  expect(calls).toEqual([]);
  expect(store.docs.get("spinJobs/spin")!.nextAttempt).toBeGreaterThan(now);
  await new LocationExtraction(store.db).run(["spin"]);
  await worker.run(["spin"]);
  expect(calls).toEqual(["GOLO 40"]);
});

test("a source revision during inference prevents publication of the stale full result", async () => {
  const store = new TestFirestore();
  spinFixture(store);
  const catalog = { ready: true, revision: "r1", events: [spinEvent] };
  const worker = new SpinMatching(
    store.db,
    catalog,
    "test-key",
    undefined,
    async () => {
      catalog.revision = "r2";
      catalog.events = [
        { ...spinEvent, description: "Revised full narrative" },
      ];
      return spinResponse(spinEvent.id);
    },
  );
  await worker.run(["spin"]);
  expect(store.docs.get("messages/spin")?.spinEventId).toBeUndefined();
  expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(false);
  expect(store.docs.get("spinJobs/spin")).toMatchObject({
    state: "waiting",
    checkedRevision: "r1",
    leaseUntil: 0,
  });
  expect(store.docs.get("spinJobs/spin")).not.toHaveProperty("result");
  expect(
    worker.canRun(store.docs.get("spinJobs/spin") as unknown as SpinJob),
  ).toBe(true);
  await worker.run(["spin"]);
  await worker.run(["spin"]);
  expect(store.docs.get("messages/spin")?.spinMatchStatus).toBe("confirmed");
  expect(store.docs.get(`spinEvents/${spinEvent.id}`)?.description).toBe(
    "Revised full narrative",
  );
  expect(store.docs.has("spinJobs/spin")).toBe(false);
});

test("a stale invalid-link decision preserves its existing link until fresh review", async () => {
  const store = new TestFirestore();
  spinFixture(store, { reviewEventId: spinEvent.id });
  store.put("messages/spin", {
    ...store.docs.get("messages/spin"),
    spinEventId: spinEvent.id,
    spinMatchStatus: "confirmed",
  });
  store.put("messages/repeat", {
    duplicateOf: "spin",
    deleted: true,
    spinEventId: spinEvent.id,
  });
  store.put(`spinEvents/${spinEvent.id}`, { ...spinEvent });
  const catalog = { ready: true, revision: "r1", events: [spinEvent] };
  let requests = 0;
  const worker = new SpinMatching(
    store.db,
    catalog,
    "test-key",
    undefined,
    async () => {
      requests++;
      if (requests === 1) {
        catalog.revision = "r2";
        return spinResponse(null, null, "invalid");
      }
      return spinResponse(spinEvent.id, null, "valid");
    },
  );
  await worker.run(["spin"]);
  for (const id of ["spin", "repeat"]) {
    expect(store.docs.get(`messages/${id}`)?.spinEventId).toBe(spinEvent.id);
    expect(store.docs.get(`messages/${id}`)).not.toHaveProperty(
      "spinRejectedEventIds",
    );
  }
  expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(true);
  expect(store.docs.get("spinJobs/spin")).toMatchObject({
    state: "waiting",
    reviewEventId: spinEvent.id,
    checkedRevision: "r1",
    leaseUntil: 0,
  });
  expect(store.docs.get("spinJobs/spin")).not.toHaveProperty("result");
  expect(store.docs.get("spinJobs/spin")).not.toHaveProperty("reviewStatus");
  await worker.run(["spin"]);
  await worker.run(["spin"]);
  expect(requests).toBe(2);
  expect(store.docs.get("messages/spin")?.spinEventId).toBe(spinEvent.id);
  expect(store.docs.has("spinJobs/spin")).toBe(false);
});

test("an expired paid result remains publishable despite a newer ready catalogue", async () => {
  const store = new TestFirestore();
  spinFixture(store, {
    state: "ready",
    result: spinEvent,
    checkedRevision: "r1",
  });
  setSystemTime(now + SPIN_MATCHING_HORIZON);
  const worker = new SpinMatching(store.db, {
    ready: true,
    revision: "r2",
    events: [spinEvent],
  });
  await worker.run(["spin"]);
  expect(store.docs.get("messages/spin")?.spinEventId).toBe(spinEvent.id);
  expect(store.docs.has("spinJobs/spin")).toBe(false);
});

test("retrying a report update retains an unprocessed review of the changed catalog", async () => {
  const store = new TestFirestore();
  spinFixture(store);
  store.docs.delete("spinJobs/spin");
  store.put("messages/spin", {
    ...store.docs.get("messages/spin"),
    spinEventId: spinEvent.id,
    spinMatchStatus: "confirmed",
  });
  store.put(`spinEvents/${spinEvent.id}`, { ...spinEvent });
  const temporary = await mkdtemp(join(tmpdir(), "subpager-spin-review-"));
  const cachePath = join(temporary, "candidates.json");
  const feedUrl = "https://spin3.sos112.si/javno/ODApi/184";
  let description = spinEvent.description;
  let worker: SpinMatching;
  const sync = new SpinSync(
    store.db,
    feedUrl,
    () => {},
    cachePath,
    (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/odObmocje"))
        return Response.json({ value: [{ items: [{ naziv: "Ig" }] }] });
      if (url === feedUrl)
        return new Response(
          `<rss><channel><item><title>${spinEvent.title}</title><guid>https://spin3.sos112.si/javno/zemljevid/${spinEvent.id}</guid><description>${description}</description><pubDate>${new Date(spinEvent.eventAt).toUTCString()}</pubDate></item></channel></rss>`,
        );
      return Response.json({ value: { obcinaNaziv: "Ig" } });
    }) as typeof fetch,
    (id) => worker.review(id),
  );
  let requests = 0;
  worker = new SpinMatching(store.db, sync, "test-key", undefined, async () => {
    requests++;
    return spinResponse(null, null, "invalid");
  });
  try {
    await sync.run();
    const revision = sync.revision;
    description = "A different incident.";
    store.rejectWrite = (path) => path === `spinEvents/${spinEvent.id}`;
    await expect(sync.run()).rejects.toThrow(
      "Simulated Firestore write outage",
    );
    expect(sync.revision).toBe(revision);
    expect(sync.events[0]?.description).toBe(spinEvent.description);
    expect(JSON.parse(await readFile(cachePath, "utf8"))[0]?.description).toBe(
      description,
    );
    expect(store.docs.get("spinJobs/spin")?.checkedRevision).toBe(revision);
    expect(
      worker.canRun(store.docs.get("spinJobs/spin") as unknown as SpinJob),
    ).toBe(false);
    store.rejectWrite = undefined;
    await sync.run();
    expect(sync.revision).not.toBe(revision);
    expect(store.docs.get("spinJobs/spin")?.checkedRevision).toBe(revision);
    expect(
      worker.canRun(store.docs.get("spinJobs/spin") as unknown as SpinJob),
    ).toBe(true);
    await worker.run(["spin"]);
    await worker.run(["spin"]);
    expect(requests).toBe(1);
    expect(store.docs.get("messages/spin")?.spinEventId).toBeUndefined();
    expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(false);
  } finally {
    await sync.stop();
    await rm(temporary, { recursive: true, force: true });
  }
});

test("a report review invalidates an in-flight removal decision and waits for the updated catalog", async () => {
  const store = new TestFirestore();
  spinFixture(store, { reviewEventId: spinEvent.id });
  store.put("messages/spin", {
    ...store.docs.get("messages/spin"),
    spinEventId: spinEvent.id,
  });
  store.put(`spinEvents/${spinEvent.id}`, { ...spinEvent });
  const catalog = { ready: true, revision: "r1", events: [spinEvent] };
  let started!: () => void;
  let respond!: (response: Response) => void;
  const startedRequest = new Promise<void>((resolve) => {
    started = resolve;
  });
  const response = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  const worker = new SpinMatching(
    store.db,
    catalog,
    "test-key",
    undefined,
    async () => {
      started();
      return response;
    },
  );
  const inFlight = worker.run(["spin"]);
  await startedRequest;
  await worker.review(spinEvent.id);
  expect(store.docs.get("spinJobs/spin")).toMatchObject({
    state: "waiting",
    attempts: 2,
    leaseUntil: 0,
    checkedRevision: "r1",
  });
  catalog.revision = "r2";
  respond(spinResponse(null, null, "invalid"));
  await inFlight;
  expect(store.docs.get("messages/spin")?.spinEventId).toBe(spinEvent.id);
  expect(store.docs.has(`spinEvents/${spinEvent.id}`)).toBe(true);
  expect(store.docs.get("spinJobs/spin")?.state).toBe("waiting");
  expect(
    worker.canRun(store.docs.get("spinJobs/spin") as unknown as SpinJob),
  ).toBe(true);
});

test("quota pauses persist their next attempt without consuming the ordinary failure budget", async () => {
  const store = new TestFirestore();
  spinFixture(store);
  let requests = 0;
  const worker = new SpinMatching(
    store.db,
    { ready: true, revision: "r1", events: [spinEvent] },
    "benchmark-key",
    undefined,
    async () => {
      requests++;
      return new Response("", { status: 429 });
    },
  );
  await worker.run(["spin"]);
  expect(worker.pausedUntil).toBe(now + 3_600_000);
  expect(store.docs.get("spinJobs/spin")).toMatchObject({
    active: true,
    state: "pending",
    failures: 0,
    nextAttempt: now + 3_600_000,
    leaseUntil: 0,
    lastError: "OpenAI HTTP 429",
  });
  await worker.run(["spin"]);
  expect(requests).toBe(1);
});
