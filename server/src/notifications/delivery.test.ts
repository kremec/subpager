import {
  afterEach,
  beforeEach,
  expect,
  mock,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { now, pushFixture, TestFirestore, usersFixture } from "../../test/jobs";
import { PushDelivery, type PushJob } from "./delivery";

beforeEach(() => setSystemTime(now));
afterEach(() => setSystemTime());

function recipients(store: TestFirestore, id = "push") {
  return (store.docs.get(`pushJobs/${id}`) as unknown as PushJob).recipients;
}

function mergePushes(store: TestFirestore, ids: string[]) {
  const first = ids[0]!;
  const combined = ids.flatMap((id) => recipients(store, id));
  store.put(`pushJobs/${first}`, {
    ...store.docs.get(`pushJobs/${first}`),
    recipients: combined,
  });
  for (const id of ids.slice(1)) store.docs.delete(`pushJobs/${id}`);
}

test("downtime delivery rechecks opt-in and needs no pager message", async () => {
  const store = new TestFirestore();
  const ids = ["enabled", "disabled", "revoked", "rotated"];
  for (const id of ids) {
    pushFixture(store, id, {
      kind: "downtime",
      title: "Subpager reception is down",
      body: "The USB receiver is unavailable.",
    });
    store.put(`users/${id}`, {
      approved: true,
      expoPushToken: `token-${id}`,
      notifyDowntime: true,
    });
  }
  mergePushes(store, ids);
  delete store.docs.get("pushJobs/enabled")!.messageId;
  const users = usersFixture(store);
  for (const [id, changes] of [
    ["disabled", { maintainer: false }],
    ["revoked", { approved: false }],
    ["rotated", { expoPushToken: "new-token" }],
  ] as const)
    store.put(`users/${id}`, {
      ...store.docs.get(`users/${id}`),
      ...changes,
    });
  store.publishUsers();
  let requests = 0;
  await new PushDelivery(
    store.db,
    async (_url, options) => {
      requests++;
      const body = JSON.parse(options.body as string);
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({
        to: "token-enabled",
        title: "Subpager reception is down",
        body: "The USB receiver is unavailable.",
        channelId: "pager-alerts",
      });
      expect(body[0].data).toEqual({ kind: "downtime" });
      return Response.json({ data: [{ status: "ok", id: "ticket" }] });
    },
    undefined,
    users,
  ).run(["enabled"]);
  expect(requests).toBe(1);
  expect(recipients(store, "enabled").map((user) => user.state)).toEqual([
    "receipt",
    "failed",
    "failed",
    "failed",
  ]);
  users.stop();
});

test("100 recipients share one job through sending and receipt checks", async () => {
  const store = new TestFirestore();
  pushFixture(store);
  for (let index = 1; index < 100; index++)
    store.put(`users/${index}`, {
      approved: true,
      expoPushToken: `token-${index}`,
    });
  const users = usersFixture(store);
  store.put("pushJobs/push", {
    ...store.docs.get("pushJobs/push"),
    recipients: users.recipients(),
  });
  const endpoints: string[] = [];
  const worker = new PushDelivery(
    store.db,
    async (url, options) => {
      endpoints.push(url);
      const body = JSON.parse(options.body as string);
      if (url.endsWith("/send")) {
        expect(body).toHaveLength(100);
        return Response.json({
          data: body.map((_value: unknown, index: number) => ({
            status: "ok",
            id: `ticket-${index}`,
          })),
        });
      }
      expect(body.ids).toHaveLength(100);
      return Response.json({
        data: Object.fromEntries(
          body.ids.map((id: string) => [id, { status: "ok" }]),
        ),
      });
    },
    undefined,
    users,
  );
  await worker.run(["push"]);
  expect(recipients(store)).toHaveLength(100);
  expect(
    recipients(store).every((recipient) => recipient.state === "receipt"),
  ).toBe(true);
  expect(store.docs.get("pushJobs/push")).toMatchObject({
    nextAttempt: now + 900_000,
    attempts: 1,
  });
  setSystemTime(now + 900_000);
  await worker.run(["push"]);
  expect(endpoints).toHaveLength(2);
  expect(store.reads).toBe(4);
  expect(store.writes).toBe(3);
  expect(endpoints[1]).toEndWith("/getReceipts");
  expect(store.docs.has("pushJobs/push")).toBe(false);
  users.stop();
});

test("mixed and missing ticket results retry only unaccepted recipients", async () => {
  const store = new TestFirestore();
  for (const id of ["one", "two", "three"]) pushFixture(store, id);
  mergePushes(store, ["one", "two", "three"]);
  const users = usersFixture(store);
  let requests = 0;
  const worker = new PushDelivery(
    store.db,
    async (_url, options) => {
      requests++;
      if (requests === 1)
        return Response.json({
          data: [
            { status: "ok", id: "ticket" },
            { status: "error", details: { error: { bad: true } } },
          ],
        });
      const body = JSON.parse(options.body as string) as { to: string }[];
      expect(body.map((item) => item.to)).toEqual(["token-two", "token-three"]);
      return Response.json({
        data: [
          { status: "ok", id: "two-ticket" },
          { status: "ok", id: "three-ticket" },
        ],
      });
    },
    undefined,
    users,
  );
  await worker.run(["one"]);
  expect(recipients(store, "one")[0]).toMatchObject({
    state: "receipt",
    ticketId: "ticket",
    receiptExpiresAt: now + 86_400_000,
  });
  expect(recipients(store, "one")[1]).toMatchObject({
    state: "pending",
    lastError: "Expo notification error",
    nextAttempt: now + 1000,
  });
  expect(recipients(store, "one")[2]).toMatchObject({
    state: "pending",
    lastError: "Expo result not available",
  });
  setSystemTime(now + 1000);
  await worker.run(["one"]);
  expect(
    recipients(store, "one").every(
      (recipient) => recipient.state === "receipt",
    ),
  ).toBe(true);
  expect(requests).toBe(2);
  users.stop();
});

test("cached approval and token changes suppress recipients but same-token registration is allowed", async () => {
  const store = new TestFirestore();
  for (const id of ["revoked", "rotated", "same"]) pushFixture(store, id);
  mergePushes(store, ["revoked", "rotated", "same"]);
  const users = usersFixture(store);
  store.put("users/revoked", {
    approved: false,
    expoPushToken: "token-revoked",
  });
  store.put("users/rotated", { approved: true, expoPushToken: "new-token" });
  store.put("users/same", { approved: true, expoPushToken: "token-same" });
  store.publishUsers();
  await new PushDelivery(
    store.db,
    async (_url, options) => {
      const body = JSON.parse(options.body as string) as {
        to: string;
        title: string;
        body: string;
      }[];
      expect(body.map((item) => item.to)).toEqual(["token-same"]);
      expect(body[0]).toMatchObject({
        title: "0790793 · 08/10/2026, 08:57",
        body: "VAJA GORI V ŠOLI GOLO.",
        data: { messageId: "message" },
      });
      return Response.json({ data: [{ status: "ok", id: "ticket" }] });
    },
    undefined,
    users,
  ).run(["revoked"]);
  expect(
    recipients(store, "revoked").map((recipient) => recipient.state),
  ).toEqual(["failed", "failed", "receipt"]);
  users.stop();
});

test("iOS urgency follows the current device permission only for real pager calls", async () => {
  const store = new TestFirestore();
  const ids = ["critical", "time-sensitive", "standard"];
  for (const id of ids) {
    pushFixture(store, id, {
      pagerSessionId: "session",
      pagerRevision: 2,
      title: "First\nSecond",
      body: "POŽAR",
    });
    if (id !== "standard")
      store.put(`users/${id}`, {
        approved: true,
        expoPushToken: `token-${id}`,
        iosPagerAlerts: id,
      });
  }
  mergePushes(store, ids);
  const users = usersFixture(store);
  let sent: Record<string, unknown>[] = [];
  const delivery = new PushDelivery(
    store.db,
    async (_url, options) => {
      sent = JSON.parse(options.body as string);
      return Response.json({
        data: sent.map((_, i) => ({ status: "ok", id: String(i) })),
      });
    },
    undefined,
    users,
  );
  await delivery.run(["critical"]);
  expect(sent[0]).toMatchObject({
    interruptionLevel: "critical",
    relevanceScore: 1,
    collapseId: "session",
    categoryId: "pager-units",
  });
  expect(sent[0]).not.toHaveProperty("sound");
  expect(sent[1]).toMatchObject({
    interruptionLevel: "time-sensitive",
    sound: "default",
  });
  expect(sent[2]).not.toHaveProperty("interruptionLevel");
  users.stop();
});

test("pager replacements keep the full latest title and use data delivery only for capable Android", async () => {
  const store = new TestFirestore();
  const oldTitle =
    "123 · 08/10/2026, 08:57\nPGD Druga enota · 08/10/2026, 08:58";
  const title = `${oldTitle}\n456 · 08/10/2026, 08:59`;
  const body = "VAJA GORI V ŠOLI GOLO.";
  for (const id of ["android", "standard", "rolled-back"])
    pushFixture(store, id, {
      pagerSessionId: "pager-session",
      pagerRevision: 2,
      title: oldTitle,
      body,
    });
  store.put("users/android", {
    approved: true,
    expoPushToken: "token-android",
    androidPagerRows: true,
  });
  store.put("users/rolled-back", {
    approved: true,
    expoPushToken: "token-rolled-back",
    androidPagerRows: false,
    iosPagerAlerts: "critical",
  });
  store.put("pushSessions/message", {
    id: "pager-session",
    start: now,
    title,
    revision: 3,
  });
  mergePushes(store, ["android", "standard", "rolled-back"]);
  const users = usersFixture(store);
  const sent = mock(async (_url: string, options: RequestInit) => {
    const data = {
      messageId: "message",
      pagerSessionId: "pager-session",
      pagerRevision: 3,
    };
    const base = { priority: "high", ttl: 300 };
    const standard = {
      ...base,
      title,
      body,
      data,
      sound: "default",
      channelId: "pager-alerts",
      tag: "pager-session",
      collapseId: "pager-session",
      categoryId: "pager-units",
    };
    expect(JSON.parse(options.body as string)).toEqual([
      {
        ...base,
        to: "token-android",
        data: { ...data, pagerTitle: title, pagerBody: body },
      },
      { ...standard, to: "token-standard" },
      { ...standard, to: "token-rolled-back" },
    ]);
    return Response.json({
      data: ["android", "standard", "rolled-back"].map((id) => ({
        status: "ok",
        id,
      })),
    });
  });
  await new PushDelivery(store.db, sent, undefined, users).run(["android"]);
  expect(sent).toHaveBeenCalledTimes(1);
  users.stop();
});

test("mixed sessions filter even the latest retry title and alert the first visible Android unit", async () => {
  const store = new TestFirestore();
  const ids = ["all", "only-kranj", "ios", "muted"];
  for (const id of ids) {
    pushFixture(store, id, {
      pagerSessionId: "session",
      pagerRevision: 2,
      region: "Kranj",
      title: "First\nSecond",
      rowRegions: ["Ljubljana", "Kranj"],
    });
    store.put(`users/${id}`, {
      approved: true,
      expoPushToken: `token-${id}`,
      androidPagerRows: id !== "ios",
      disabledRegions:
        id === "muted" ? ["Kranj"] : id === "all" ? [] : ["Ljubljana"],
    });
  }
  store.put("pushSessions/message", {
    id: "session",
    start: now,
    revision: 3,
    title: "First\nSecond\nThird",
    rowRegions: ["Ljubljana", "Kranj", "Ljubljana"],
  });
  mergePushes(store, ids);
  const users = usersFixture(store);
  const sent: unknown[] = [];
  await new PushDelivery(
    store.db,
    async (_url, options) => {
      sent.push(...JSON.parse(options.body as string));
      return Response.json({
        data: ids.slice(0, 3).map((id) => ({ status: "ok", id })),
      });
    },
    undefined,
    users,
  ).run(["all"]);
  expect(sent).toMatchObject([
    {
      to: "token-all",
      data: { pagerTitle: "First\nSecond\nThird", pagerRevision: 3 },
    },
    { to: "token-only-kranj", title: "Second", sound: "default" },
    { to: "token-ios", title: "Second", sound: "default" },
  ]);
  expect(sent[1]).not.toHaveProperty("categoryId");
  expect(recipients(store, "all")[3]?.state).toBe("failed");
  users.stop();
});

test("the initial pager push remains a standard alert on capable Android even when more units have arrived", async () => {
  const store = new TestFirestore();
  pushFixture(store, "android", {
    pagerSessionId: "pager-session",
    pagerRevision: 1,
  });
  store.put("users/android", {
    approved: true,
    expoPushToken: "token-android",
    androidPagerRows: true,
  });
  const title = "123 · 08/10/2026, 08:57\nPGD Druga enota · 08/10/2026, 08:58";
  store.put("pushSessions/message", {
    id: "pager-session",
    start: now,
    title,
    revision: 2,
  });
  const users = usersFixture(store);
  const sent = mock(async (_url: string, options: RequestInit) => {
    expect(JSON.parse(options.body as string)).toMatchObject([
      {
        to: "token-android",
        title,
        body: "VAJA GORI V ŠOLI GOLO.",
        sound: "default",
        tag: "pager-session",
        data: {
          messageId: "message",
          pagerSessionId: "pager-session",
          pagerRevision: 2,
        },
      },
    ]);
    return Response.json({ data: [{ status: "ok", id: "ticket" }] });
  });
  await new PushDelivery(store.db, sent, undefined, users).run(["android"]);
  expect(sent).toHaveBeenCalledTimes(1);
  users.stop();
});

test("message preference changes suppress queued recipients and later send retries", async () => {
  const store = new TestFirestore();
  const ids = ["no-test", "no-vaja", "neither", "enabled"];
  const body = "predTeStiranje in izVaJanje";
  for (const id of ids) pushFixture(store, id, { body });
  mergePushes(store, ids);
  const users = usersFixture(store);
  expect(users.recipients(undefined, body)).toHaveLength(4);
  for (const [id, preferences] of [
    ["no-test", { showTestMessages: false }],
    ["no-vaja", { showVajaMessages: false }],
    ["neither", { showTestMessages: false, showVajaMessages: false }],
    ["enabled", { showTestMessages: true, showVajaMessages: true }],
  ] as const)
    store.put(`users/${id}`, {
      ...store.docs.get(`users/${id}`),
      ...preferences,
    });
  store.publishUsers();
  let requests = 0;
  const worker = new PushDelivery(
    store.db,
    async (_url, options) => {
      requests++;
      const payload = JSON.parse(options.body as string) as { to: string }[];
      expect(payload.map((item) => item.to)).toEqual(["token-enabled"]);
      return Response.json({
        data: [{ status: "error", details: { error: "MessageRateExceeded" } }],
      });
    },
    undefined,
    users,
  );
  await worker.run(["no-test"]);
  expect(recipients(store, "no-test").map((user) => user.state)).toEqual([
    "failed",
    "failed",
    "failed",
    "pending",
  ]);
  store.put("users/enabled", {
    ...store.docs.get("users/enabled"),
    showTestMessages: false,
  });
  store.publishUsers();
  setSystemTime(now + 1000);
  await worker.run(["no-test"]);
  expect(requests).toBe(1);
  expect(
    recipients(store, "no-test").every((user) => user.state === "failed"),
  ).toBe(true);
  users.stop();
});

test("disconnected user cache pauses pushes instead of authorizing stale data", async () => {
  const store = new TestFirestore();
  pushFixture(store);
  const users = usersFixture(store);
  store.listeners
    .find((listener) => listener.name === "users")!
    .error(new Error("User listener disconnected"));
  let requests = 0;
  await expect(
    new PushDelivery(
      store.db,
      async () => {
        requests++;
        return Response.json({ data: [] });
      },
      undefined,
      users,
    ).run(["push"]),
  ).rejects.toThrow("User listener disconnected");
  expect(requests).toBe(0);
  expect(store.writes).toBe(0);
  expect(recipients(store)[0]).toMatchObject({
    state: "pending",
    attempts: 0,
  });
  expect(() => users.recipients()).toThrow("disconnected");
  users.stop();
});

test("invalid-token receipts cannot erase newer registrations of the same token", async () => {
  const store = new TestFirestore();
  for (const id of ["old", "current"])
    pushFixture(
      store,
      id,
      { state: "receipt" },
      {
        state: "receipt",
        ticketId: `${id}-ticket`,
        receiptExpiresAt: now + 86_400_000,
      },
    );
  mergePushes(store, ["old", "current"]);
  store.put("users/old", { approved: true, expoPushToken: "token-old" });
  const users = usersFixture(store);
  await new PushDelivery(
    store.db,
    async () =>
      Response.json({
        data: {
          "old-ticket": {
            status: "error",
            details: { error: "DeviceNotRegistered" },
          },
          "current-ticket": {
            status: "error",
            details: { error: "DeviceNotRegistered" },
          },
        },
      }),
    undefined,
    users,
  ).run(["old"]);
  expect(store.docs.get("users/old")?.expoPushToken).toBe("token-old");
  expect(store.docs.get("users/current")).toEqual({
    approved: true,
    label: "Device current",
  });
  expect(store.docs.get("pushJobs/old")?.active).toBe(false);
  users.stop();
});

test.each(["rejected", "lost"])(
  "accepted tickets survive %s database acknowledgements without resending",
  async (failure) => {
    const store = new TestFirestore();
    pushFixture(store);
    const users = usersFixture(store);
    let requests = 0;
    const worker = new PushDelivery(
      store.db,
      async () => {
        requests++;
        store.loseAcknowledgement = failure === "lost";
        return Response.json({ data: [{ status: "ok", id: "ticket" }] });
      },
      undefined,
      users,
    );
    if (failure === "rejected")
      store.rejectWrite = (_path, patch) => patch.state === "receipt";
    await expect(worker.run(["push"])).rejects.toThrow(
      failure === "rejected" ? "write outage" : "acknowledgement lost",
    );
    store.rejectWrite = undefined;
    store.loseAcknowledgement = false;
    await worker.run(["push"]);
    expect(requests).toBe(1);
    expect(recipients(store)[0]?.ticketId).toBe("ticket");
    users.stop();
  },
);

test("a peer skips a live push claim and takes over after the receiver stops responding", async () => {
  const store = new TestFirestore();
  pushFixture(store);
  const users = usersFixture(store);
  const sends: number[] = [];
  const peer = new PushDelivery(
    store.db,
    async () => {
      sends.push(Date.now());
      return Response.json({ data: [{ status: "ok", id: "peer" }] });
    },
    undefined,
    users,
  );
  await new PushDelivery(
    store.db,
    async () => {
      await peer.run(["push"]);
      setSystemTime(now + 31_000);
      await peer.run(["push"]);
      return Response.json({ data: [{ status: "ok", id: "late" }] });
    },
    undefined,
    users,
  ).run(["push"]);
  expect(sends).toEqual([now + 31_000]);
  expect(recipients(store)[0]?.ticketId).toBe("peer");
  users.stop();
});

test("leased and expired recipients do not call Expo", async () => {
  const store = new TestFirestore();
  pushFixture(store, "leased", { leaseUntil: now + 30_000 });
  pushFixture(store, "expired", { expiresAt: now });
  pushFixture(
    store,
    "receipt",
    { state: "receipt" },
    { state: "receipt", receiptExpiresAt: now },
  );
  const users = usersFixture(store);
  let requests = 0;
  const worker = new PushDelivery(
    store.db,
    async () => {
      requests++;
      return Response.json({ data: [] });
    },
    undefined,
    users,
  );
  for (const id of ["leased", "expired", "receipt"]) await worker.run([id]);
  expect(requests).toBe(0);
  expect(store.docs.get("pushJobs/expired")?.state).toBe("expired");
  expect(store.docs.get("pushJobs/receipt")?.state).toBe("expired");
  users.stop();
});

test("a slow claim cannot start a request that could outlive its lease", async () => {
  const store = new TestFirestore();
  pushFixture(store);
  const users = usersFixture(store);
  const transact = store.runTransaction.bind(store);
  const slowCommit = spyOn(store, "runTransaction").mockImplementation(
    async (callback) => {
      const result = await transact(callback);
      setSystemTime(now + 25_000);
      return result;
    },
  );
  let requests = 0;
  try {
    await new PushDelivery(
      store.db,
      async () => {
        requests++;
        return Response.json({ data: [] });
      },
      undefined,
      users,
    ).run(["push"]);
    expect(requests).toBe(0);
    expect(recipients(store)[0]).toMatchObject({
      state: "pending",
      lastError: "Push lease is too close to expiry",
      nextAttempt: now + 26_000,
    });
  } finally {
    users.stop();
    slowCommit.mockRestore();
  }
});

test("receipt retries retain tickets after message expiry and skip completed recipients", async () => {
  const store = new TestFirestore();
  for (const id of ["one", "two"])
    pushFixture(
      store,
      id,
      { state: "receipt", expiresAt: now - 1 },
      {
        state: "receipt",
        ticketId: `${id}-ticket`,
        receiptExpiresAt: now + 86_400_000,
      },
    );
  mergePushes(store, ["one", "two"]);
  const users = usersFixture(store);
  const worker = new PushDelivery(
    store.db,
    async (url, options) => {
      expect(url).toEndWith("/getReceipts");
      const body = JSON.parse(options.body as string) as { ids: string[] };
      if (Date.now() === now) {
        expect(body.ids).toEqual(["one-ticket", "two-ticket"]);
        return Response.json({ data: { "one-ticket": { status: "ok" } } });
      }
      expect(body.ids).toEqual(["two-ticket"]);
      return Response.json({ data: { "two-ticket": { status: "ok" } } });
    },
    undefined,
    users,
  );
  await worker.run(["one"]);
  expect(recipients(store, "one").map((recipient) => recipient.state)).toEqual([
    "sent",
    "receipt",
  ]);
  setSystemTime(now + 1000);
  await worker.run(["one"]);
  expect(store.docs.has("pushJobs/one")).toBe(false);
  users.stop();
});

test("a lost final delete acknowledgement never sends a completed batch again", async () => {
  const store = new TestFirestore();
  pushFixture(
    store,
    "push",
    { state: "receipt" },
    {
      state: "receipt",
      ticketId: "ticket",
      receiptExpiresAt: now + 86_400_000,
    },
  );
  const users = usersFixture(store);
  let requests = 0;
  const worker = new PushDelivery(
    store.db,
    async (url) => {
      requests++;
      expect(url).toEndWith("/getReceipts");
      store.loseAcknowledgement = true;
      return Response.json({ data: { ticket: { status: "ok" } } });
    },
    undefined,
    users,
  );
  await expect(worker.run(["push"])).rejects.toThrow("acknowledgement lost");
  expect(store.docs.has("pushJobs/push")).toBe(false);
  store.loseAcknowledgement = false;
  await worker.run(["push"]);
  expect(requests).toBe(1);
  users.stop();
});
