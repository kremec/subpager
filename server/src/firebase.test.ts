import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Timestamp,
  FieldPath,
  FieldValue,
  Firestore,
  type Transaction,
} from "firebase-admin/firestore";
import { FirebaseBackend } from "./firebase";
import type { Reception } from "./outbox";

const idGenerator = new Firestore({ projectId: "subpager-test" });
type Fields = Record<string, unknown>;
interface Reference {
  path: string;
  id: string;
}
class Collection {
  filters: { key: string; operation: string; value: string | boolean }[] = [];
  descending = false;
  byId = false;
  afterId?: string;
  maximum = Infinity;
  constructor(
    readonly path: string,
    private documents: Map<string, Fields>,
  ) {}
  doc(id = idGenerator.collection(this.path).doc().id) {
    const path = `${this.path}/${id}`;
    return {
      path,
      id,
      set: async (fields: Fields, options?: { merge: boolean }) => {
        this.documents.set(path, {
          ...(options?.merge ? this.documents.get(path) : {}),
          ...fields,
        });
      },
    };
  }
  where(key: string, operation: string, value: string | boolean) {
    this.filters.push({ key, operation, value });
    return this;
  }
  limit(maximum: number) {
    this.maximum = maximum;
    return this;
  }
  orderBy(key: string | FieldPath, direction?: string) {
    this.byId = key instanceof FieldPath && key.isEqual(FieldPath.documentId());
    this.descending = direction === "desc";
    return this;
  }
  startAfter(id: string) {
    this.afterId = id;
    return this;
  }
  get() {
    const docs = [...this.documents.entries()]
      .filter(
        ([path, fields]) =>
          path.startsWith(`${this.path}/`) &&
          this.filters.every((filter) => {
            const value = fields[filter.key] as string | boolean;
            if (filter.operation === "array-contains")
              return Array.isArray(value) && value.includes(filter.value);
            if (filter.operation === "==") return value === filter.value;
            return filter.operation === ">="
              ? value >= filter.value
              : value <= filter.value;
          }),
      )
      .map(([path, fields]) =>
        snapshot({ path, id: path.split("/")[1]! }, fields),
      );
    if (this.descending)
      docs.sort((a, b) =>
        String(b.get("receivedAt")).localeCompare(String(a.get("receivedAt"))),
      );
    if (this.byId) docs.sort((a, b) => a.id.localeCompare(b.id));
    return {
      docs: docs
        .filter(({ id }) => !this.afterId || id.localeCompare(this.afterId) > 0)
        .slice(0, this.maximum),
    };
  }
  onSnapshot(success: (snapshot: ReturnType<Collection["get"]>) => void) {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) success(this.get());
    });
    return () => {
      cancelled = true;
    };
  }
}
function snapshot(reference: Reference, fields?: Fields) {
  return {
    ...reference,
    ref: reference,
    exists: fields !== undefined,
    data: () => fields,
    get: (key: string) => fields?.[key],
    updateTime: Timestamp.fromMillis(1),
  };
}
function database() {
  const documents = new Map<string, Fields>();
  let historyScans = 0;
  let failCommit = false;
  let loseAcknowledgement = false;
  const db = {
    collection: (name: string) => new Collection(name, documents),
    bulkWriter: () => ({
      set: async (reference: Reference, fields: Fields) => {
        if (failCommit) throw new Error("Commit not acknowledged");
        documents.set(reference.path, fields);
      },
      delete: async (reference: Reference) => {
        if (failCommit) throw new Error("Commit not acknowledged");
        documents.delete(reference.path);
      },
      close: async () => {},
    }),
    batch: () => {
      const writes: (() => void)[] = [];
      return {
        set: (reference: Reference, fields: Fields) =>
          writes.push(() => documents.set(reference.path, fields)),
        commit: async () => {
          if (failCommit) throw new Error("Commit not acknowledged");
          for (const write of writes) write();
        },
      };
    },
    runTransaction: async function run<T>(
      callback: (transaction: Transaction) => Promise<T>,
    ): Promise<T> {
      // Like Firestore, retry when another writer changed a document we read.
      const reads = new Map<string, Fields | undefined>();
      const get = (ref: Reference) => {
        if (!reads.has(ref.path)) reads.set(ref.path, documents.get(ref.path));
        return snapshot(ref, reads.get(ref.path));
      };
      const writes: (() => void)[] = [];
      const transaction = {
        get: async (target: Reference | Collection) => {
          if (writes.length) throw new Error("Read after transaction write");
          if (target instanceof Collection) {
            if (target.path === "messages" && !target.filters.length)
              historyScans++;
            return target.get();
          }
          return get(target);
        },
        getAll: async (...refs: Reference[]) => {
          if (writes.length) throw new Error("Read after transaction write");
          return refs.map(get);
        },
        create: (reference: Reference, fields: Fields) => {
          if (documents.has(reference.path))
            throw new Error("Existing document");
          writes.push(() => documents.set(reference.path, fields));
        },
        update: (reference: Reference, fields: Fields) =>
          writes.push(() =>
            documents.set(reference.path, {
              ...documents.get(reference.path),
              ...fields,
            }),
          ),
        set: (reference: Reference, fields: Fields) =>
          writes.push(() => documents.set(reference.path, fields)),
        delete: (reference: Reference) =>
          writes.push(() => documents.delete(reference.path)),
      };
      const result = await callback(transaction as never);
      for (const [path, value] of reads)
        if (documents.get(path) !== value) return run(callback);
      if (failCommit) throw new Error("Commit not acknowledged");
      for (const write of writes) write();
      if (loseAcknowledgement) throw new Error("Commit acknowledgement lost");
      return result;
    },
  };
  return {
    backend: new FirebaseBackend(db as never as Firestore),
    get historyScans() {
      return historyScans;
    },
    documents,
    loseAcknowledgement: (value: boolean) => {
      loseAcknowledgement = value;
    },
    fail: (value: boolean) => {
      failCommit = value;
    },
  };
}
function page(offset = 0, source = offset + 1): Reception {
  return {
    sourceId: `Reception${String(source).padStart(11, "0")}`,
    receivedAt: new Date(1_790_000_000_000 + offset).toISOString(),
    ric: 123,
    function: 3,
    type: "alpha",
    content: "ŠOLA<LF>GOLO<EOT><NUL>",
  };
}

test("overlapping receivers commit one event, alert and enrichment even on a concurrent first reception", async () => {
  const { backend, documents } = database();
  const other = new FirebaseBackend(backend.db);
  documents.set("users/phone", { approved: true, expoPushToken: "token" });
  await Promise.all([backend.users.ready(), other.users.ready()]);
  const first = {
    ...page(),
    content: "PROMETNA NESREČA PRI ŠOLI NA GLAVNI CESTI 12 - POTREBNA POMOČ",
  };
  const duplicate = {
    ...page(500),
    content: first.content.replace("NESREČA", "NESRE?A"),
  };
  const now = Date.parse(duplicate.receivedAt);
  await Promise.all([
    backend.ingest([first], true, now),
    other.ingest([duplicate], true, now),
  ]);
  for (const name of ["messages", "pushJobs", "locationJobs", "spinJobs"])
    expect(
      [...documents.keys()].filter((path) => path.startsWith(name + "/")),
    ).toHaveLength(1);
  const committed = [...documents.entries()];
  await other.ingest([duplicate, first], true, now);
  expect([...documents.entries()]).toEqual(committed);

  // Two distinct units racing to update that same event must both survive.
  const second = { ...page(1000), ric: 456, content: first.content };
  const third = { ...page(2000), ric: 789, content: duplicate.content };
  await Promise.all([
    backend.ingest([third], true, now + 2000),
    other.ingest([second], true, now + 2000),
  ]);
  const session = [...documents].find(([key]) =>
    key.startsWith("pushSessions/"),
  )![1];
  expect(session.revision).toBe(3);
  expect(session.title).toBe(
    "123 · 21/09/2026, 16:13\n456 · 21/09/2026, 16:13\n789 · 21/09/2026, 16:13",
  );
  backend.users.stop();
  other.users.stop();
});

test("the first indexed day keeps legacy events and deletion markers, then skips full history scans", async () => {
  const store = database();
  const { backend, documents } = store;
  const first = page();
  const legacy = {
    function: first.function,
    type: first.type,
    content: "ŠOLA GOLO",
    receptions: [{ ric: first.ric, time: first.receivedAt }],
  };
  documents.set("messages/legacy", legacy);
  documents.set("messages/removed", {
    ...legacy,
    content: "VAJA",
    deleted: true,
  });
  const now = Date.parse(first.receivedAt);
  await backend.ingest([{ ...page(500), content: "ŠOLA GOLO 12" }], false, now);
  await backend.ingest(
    [page(1000), { ...page(2000), content: "VAJA" }],
    false,
    now,
  );
  expect(
    [...documents.keys()].filter((path) => path.startsWith("messages/")),
  ).toHaveLength(3);
  expect(documents.get("messages/removed")).toMatchObject({ deleted: true });

  const tomorrow = page(86_400_000);
  await backend.ingest([tomorrow], false, now + 86_400_000);
  expect(documents.has(`messages/${tomorrow.sourceId}`)).toBe(true);
  expect(store.historyScans).toBe(1);
});

test("a second receiver can report an earlier unit without losing its row or alerting twice", async () => {
  const { backend, documents, loseAcknowledgement } = database();
  const other = new FirebaseBackend(backend.db);
  documents.set("users/phone", { approved: true, expoPushToken: "token" });
  const first = page(10_000);
  const earlier = { ...page(), ric: 456 };
  const now = Date.parse(first.receivedAt);
  await backend.ingest([first], true, now);
  loseAcknowledgement(true);
  await expect(other.ingest([earlier], true, now)).rejects.toThrow(
    "acknowledgement lost",
  );
  loseAcknowledgement(false);
  await other.ingest([earlier], true, now);
  const jobs = [...documents.entries()]
    .filter(([path]) => path.startsWith("pushJobs/"))
    .map(([, job]) => job);
  expect(jobs).toMatchObject([
    { pagerSessionId: first.sourceId, pagerRevision: 1 },
    {
      pagerSessionId: first.sourceId,
      pagerRevision: 2,
      title: "456 · 21/09/2026, 16:13\n123 · 21/09/2026, 16:13",
    },
  ]);
  backend.users.stop();
  other.users.stop();
});

test("a late unit from a previous batch never moves the current alert backwards", async () => {
  const { backend, documents } = database();
  documents.set("users/phone", { approved: true, expoPushToken: "token" });
  const calls = [0, 240, 170, 360].map((seconds, index) => ({
    ...page(seconds * 1000),
    ric: 100 + index,
  }));
  let now = 0;
  for (const call of calls) {
    now = Math.max(now, Date.parse(call.receivedAt));
    await backend.ingest([call], true, now);
  }
  const jobs = [...documents.entries()]
    .filter(([path]) => path.startsWith("pushJobs/"))
    .map(([, job]) => job);
  expect(jobs.map((job) => job.pagerSessionId)).toEqual([
    calls[0]!.sourceId,
    calls[1]!.sourceId,
    calls[1]!.sourceId,
  ]);
  expect(jobs[2]!.title).toBe(
    "101 · 21/09/2026, 16:17\n103 · 21/09/2026, 16:19",
  );
  backend.users.stop();
});

test("the same page on either side of Ljubljana midnight produces one event and one alert in either arrival order", async () => {
  const before = { ...page(), receivedAt: "2026-10-12T21:59:58Z" };
  const after = { ...page(1), receivedAt: "2026-10-12T22:00:02Z" };
  for (const pair of [
    [before, after],
    [after, before],
  ] as const) {
    const { backend, documents } = database();
    const peer = new FirebaseBackend(backend.db);
    documents.set("users/phone", { approved: true, expoPushToken: "token" });
    const now = Date.parse(after.receivedAt);
    await Promise.all([backend.users.ready(), peer.users.ready()]);
    await Promise.all([
      backend.ingest([pair[0]], true, now),
      peer.ingest([pair[1]], true, now),
    ]);
    for (const collection of [
      "messages",
      "pushJobs",
      "locationJobs",
      "spinJobs",
    ])
      expect(
        [...documents.keys()].filter((key) => key.startsWith(collection + "/")),
      ).toHaveLength(1);
    backend.users.stop();
    peer.users.stop();
  }
});

test("monthly tests are visible daily events and respect test notification preferences", async () => {
  const { backend, documents } = database();
  documents.set("users/approved", {
    expoPushToken: "ExponentPushToken[test]",
    approved: true,
  });
  documents.set("users/no-tests", {
    approved: true,
    expoPushToken: "token",
    showTestMessages: false,
  });
  const first = {
    ...page(),
    content: "TEST - MESEČNI- prejem javi poveljniku",
    receivedAt: "2026-10-12T21:59:55Z",
  };
  const second = {
    ...first,
    sourceId: page(1).sourceId,
    ric: 456,
    receivedAt: "2026-10-12T21:59:58Z",
  };
  const tomorrow = {
    ...first,
    sourceId: page(2).sourceId,
    receivedAt: "2026-10-12T22:00:56Z",
  };
  await backend.ingest(
    [first, second, tomorrow],
    true,
    Date.parse(tomorrow.receivedAt),
  );
  const events = [...documents.entries()].filter(([path]) =>
    path.startsWith("messages/"),
  );
  expect(events.map(([, data]) => data.receptions)).toEqual([
    [first, second].map((item) => ({
      ric: item.ric,
      time: new Date(item.receivedAt).toISOString(),
    })),
    [{ ric: tomorrow.ric, time: new Date(tomorrow.receivedAt).toISOString() }],
  ]);
  expect(events.every(([, data]) => data.deleted !== true)).toBe(true);
  const pushes = [...documents.entries()].filter(([path]) =>
    path.startsWith("pushJobs/"),
  );
  expect(
    pushes.map(([, push]) => [push.pagerSessionId, push.pagerRevision]),
  ).toEqual([
    [first.sourceId, 1],
    [first.sourceId, 2],
    [tomorrow.sourceId, 1],
  ]);
  for (const [, push] of pushes)
    expect(
      (push.recipients as { deviceId: string }[]).map((item) => item.deviceId),
    ).toEqual(["approved"]);
  const committed = [...documents.entries()];
  await new FirebaseBackend(backend.db).ingest(
    [first, second, tomorrow],
    false,
  );
  expect([...documents.entries()]).toEqual(committed);
  backend.users.stop();
});

test("tone-only receptions are discarded before storage or jobs, including retries and imports", async () => {
  const { backend, documents } = database();
  documents.set("users/approved", {
    expoPushToken: "ExponentPushToken[test]",
    approved: true,
  });
  const first = { ...page(), function: 2, type: "tone" as const, content: "" };
  const later = {
    ...page(600_000),
    ric: 456,
    function: 2,
    type: "tone" as const,
    content: "",
  };
  await backend.ingest([first, later], true, Date.parse(first.receivedAt));
  const restarted = new FirebaseBackend(backend.db);
  await restarted.ingest([first, later], false);
  expect([...documents.keys()]).toEqual(["users/approved"]);
  const next = {
    ...page(86_400_000, 3),
    function: 2,
    type: "tone" as const,
    content: "",
  };
  await restarted.ingest([next], true, Date.parse(next.receivedAt));
  expect([...documents.keys()]).toEqual(["users/approved"]);
  const visible = page(86_400_001, 4);
  await restarted.ingest([visible], true, Date.parse(visible.receivedAt));
  expect(
    documents.get(`messages/${visible.sourceId}`)?.deleted,
  ).toBeUndefined();
  expect(
    [...documents.keys()].filter((key) => key.startsWith("pushJobs/")),
  ).toHaveLength(1);
});

test("deletions retain a readable marker, remove pending jobs atomically and suppress reception retries", async () => {
  const { backend, documents, fail } = database();
  const reception = page();
  const path = `messages/${reception.sourceId}`;
  await backend.ingest([reception], false);
  documents.set(path, {
    ...documents.get(path),
    location: "Old location",
    spinEventId: "472470",
    spinMatchStatus: "confirmed",
    receptions: [
      { ric: reception.ric, time: reception.receivedAt, unitName: "Golo" },
    ],
  });
  documents.set(`locationJobs/${reception.sourceId}`, { active: true });
  documents.set(`spinJobs/${reception.sourceId}`, { active: true });
  documents.set("pushJobs/matching", {
    active: true,
    messageId: reception.sourceId,
  });
  documents.set("pushJobs/other", { active: true, messageId: "other" });
  documents.set("pushJobs/completed", {
    active: false,
    messageId: reception.sourceId,
  });
  fail(true);
  await expect(backend.deleteMessage(reception.sourceId)).rejects.toThrow(
    "Commit not acknowledged",
  );
  expect(documents.get(path)?.content).toBe("ŠOLA GOLO");
  expect(documents.has(`spinJobs/${reception.sourceId}`)).toBe(true);
  expect(documents.has("pushJobs/matching")).toBe(true);
  fail(false);
  await backend.deleteMessage(reception.sourceId);
  expect(documents.get(path)).toEqual({
    receptions: [{ ric: reception.ric, time: reception.receivedAt }],
    function: reception.function,
    type: reception.type,
    content: "ŠOLA GOLO",
    location: "Old location",
    spinEventId: "472470",
    spinMatchStatus: "confirmed",
    deleted: true,
    updatedAt: FieldValue.serverTimestamp(),
  });
  expect(documents.has(`locationJobs/${reception.sourceId}`)).toBe(false);
  expect(documents.has(`spinJobs/${reception.sourceId}`)).toBe(false);
  expect(documents.has("pushJobs/matching")).toBe(false);
  expect(documents.has("pushJobs/other")).toBe(true);
  expect(documents.has("pushJobs/completed")).toBe(true);
  const deleted = [...documents.entries()];
  await backend.ingest([reception], false);
  await backend.deleteMessage(reception.sourceId);
  expect([...documents.entries()]).toEqual(deleted);
  await expect(backend.deleteMessage("missing")).rejects.toThrow(
    "Message is missing",
  );
  await expect(backend.deleteMessage("../invalid")).rejects.toThrow(
    "Invalid message ID",
  );
});

test("message, push, location and SPIN jobs commit together, and persisted IDs prevent duplicate retries", async () => {
  const { backend, documents, fail } = database();
  documents.set("users/approved", {
    expoPushToken: "ExponentPushToken[test]",
    approved: true,
  });
  documents.set("users/unapproved", {
    expoPushToken: "ExponentPushToken[other]",
    approved: false,
  });
  const reception = page();
  const now = Date.parse(reception.receivedAt);
  fail(true);
  await expect(backend.ingest([reception], true, now)).rejects.toThrow(
    "Commit not acknowledged",
  );
  expect(documents.size).toBe(2);
  fail(false);
  await backend.ingest([reception], true, now);
  expect(documents.get("pagerDays/2026-09-21")).toEqual({
    messageIds: [reception.sourceId],
  });
  const message = documents.get(`messages/${reception.sourceId}`)!;
  expect(message.content).toBe("ŠOLA GOLO");
  expect(message.sourceId).toBeUndefined();
  expect(message.id).toBeUndefined();
  expect(message.updatedAt).toEqual(FieldValue.serverTimestamp());
  const [pushPath, push] = [...documents.entries()].find(([path]) =>
    path.startsWith("pushJobs/"),
  )!;
  expect(pushPath).toMatch(/^pushJobs\/[A-Za-z0-9]{20}$/);
  expect(push.messageId).toBe(reception.sourceId);
  expect(push.body).toBe("ŠOLA GOLO");
  expect(push.title).toBe("123 · 21/09/2026, 16:13");
  expect(push.pagerSessionId).toBe(reception.sourceId);
  expect(push.pagerRevision).toBe(1);
  expect(push.recipients).toEqual([
    {
      deviceId: "approved",
      expoPushToken: "ExponentPushToken[test]",
      tokenUpdatedAt: Timestamp.fromMillis(1),
      state: "pending",
      nextAttempt: now,
      attempts: 0,
    },
  ]);
  expect(documents.get(`locationJobs/${reception.sourceId}`)?.content).toBe(
    "ŠOLA GOLO",
  );
  expect(documents.get(`spinJobs/${reception.sourceId}`)).toEqual({
    active: true,
    state: "pending",
    expiresAt: now + 3 * 24 * 60 * 60 * 1000,
    nextAttempt: now,
    attempts: 0,
    failures: 0,
    leaseUntil: 0,
  });
  const committed = [...documents.entries()];
  await backend.ingest([reception], true, now);
  await expect(
    backend.ingest([{ ...reception, content: "different" }], true, now),
  ).rejects.toThrow("conflicting content");
  expect([...documents.entries()]).toEqual(committed);
});

test("a later subscribed unit in a mixed event gets one push across overlapping receivers", async () => {
  const { backend, documents } = database();
  const other = new FirebaseBackend(backend.db);
  documents.set("users/phone", {
    approved: true,
    expoPushToken: "token",
    disabledRegions: ["Ljubljana", "unknown"],
    showTestMessages: false,
  });
  documents.set("ricUnits/123", { unitName: "PGD Golo - GZ IG pri Ljubljani" });
  documents.set("ricUnits/456", {
    unitName: "Unit - GZ Domžale",
    region: "Kranj",
  });
  const first = page();
  const second = { ...page(1000), ric: 456 };
  const now = Date.parse(second.receivedAt);
  await backend.ingest([first], true, now);
  await Promise.all([
    other.ingest([second], true, now),
    backend.ingest([{ ...page(1500), ric: 456 }], true, now),
  ]);
  await other.ingest([{ ...page(2000), ric: 456, content: "Test" }], true, now);
  await backend.ingest(
    [{ ...page(3000), ric: 999, content: "Unassigned" }],
    true,
    now,
  );
  expect(documents.get(`messages/${first.sourceId}`)?.receptions).toMatchObject(
    [
      { ric: 123, region: "Ljubljana" },
      { ric: 456, region: "Kranj" },
    ],
  );
  const jobs = [...documents]
    .filter(([key]) => key.startsWith("pushJobs/"))
    .map(([, job]) => job);
  expect(jobs).toMatchObject([
    {
      messageId: first.sourceId,
      region: "Kranj",
      rowRegions: ["Ljubljana", "Kranj"],
      recipients: [{ deviceId: "phone" }],
    },
  ]);
  backend.users.stop();
  other.users.stop();
});

test("message preferences filter push recipients independently using case-insensitive substrings", async () => {
  const { backend, documents } = database();
  for (const [id, preferences] of [
    ["default", {}],
    ["enabled", { showTestMessages: true, showVajaMessages: true }],
    ["no-test", { showTestMessages: false }],
    ["no-vaja", { showVajaMessages: false }],
    ["neither", { showTestMessages: false, showVajaMessages: false }],
  ] as const)
    documents.set(`users/${id}`, {
      approved: true,
      expoPushToken: `token-${id}`,
      ...preferences,
    });
  const cases = [
    ["GORI V ŠOLI", ["default", "enabled", "no-test", "no-vaja", "neither"]],
    ["predTeStiranje", ["default", "enabled", "no-vaja"]],
    ["izVaJanje", ["default", "enabled", "no-test"]],
    ["predTeStiranje in izVaJanje", ["default", "enabled"]],
  ] as const;
  for (const [index, [content, expected]] of cases.entries()) {
    const reception = { ...page(index), content };
    await backend.ingest([reception], true, Date.parse(reception.receivedAt));
    const push = [...documents.entries()].find(
      ([path, fields]) =>
        path.startsWith("pushJobs/") && fields.messageId === reception.sourceId,
    )![1];
    expect(
      (push.recipients as { deviceId: string }[]).map((user) => user.deviceId),
    ).toEqual([...expected]);
    expect(documents.get(`messages/${reception.sourceId}`)?.content).toBe(
      content,
    );
  }
  backend.users.stop();
});

test("new units replace a session title, while later sessions still alert independently", async () => {
  const { backend, documents } = database();
  documents.set("users/device", {
    approved: true,
    expoPushToken: "ExponentPushToken[test]",
  });
  const first = page();
  const second = { ...page(25_000), ric: 456 };
  const third = page(360_000);
  documents.set("ricUnits/456", { unitName: "PGD Druga enota" });
  await backend.ingest([first], true, Date.parse(first.receivedAt));
  documents.get(`messages/${first.sourceId}`)!.location = "ŠOLA GOLO";
  await backend.ingest([second], true, Date.parse(second.receivedAt));
  const jobs = () =>
    [...documents.entries()]
      .filter(([path]) => path.startsWith("pushJobs/"))
      .map(([, job]) => job);
  expect(jobs()).toMatchObject([
    { pagerSessionId: first.sourceId, pagerRevision: 1 },
    {
      pagerSessionId: first.sourceId,
      pagerRevision: 2,
      title: "123 · 21/09/2026, 16:13\nPGD Druga enota · 21/09/2026, 16:13",
      body: "ŠOLA GOLO",
      expiresAt: Date.parse(first.receivedAt) + 300_000,
      nextAttempt: Date.parse(second.receivedAt) + 2_000,
    },
  ]);
  await backend.ingest([third], true, Date.parse(third.receivedAt));
  expect(
    [...documents.keys()].filter((path) => path.startsWith("messages/")),
  ).toEqual([`messages/${first.sourceId}`]);
  expect(documents.get(`messages/${first.sourceId}`)).toMatchObject({
    receptions: [first, second, third].map((item) => ({
      ric: item.ric,
      time: item.receivedAt,
      ...(item === second && { unitName: "PGD Druga enota" }),
    })),
    location: "ŠOLA GOLO",
  });
  for (const key of ["ric", "rics", "receivedAt", "sourceIds"])
    expect(documents.get(`messages/${first.sourceId}`)).not.toHaveProperty(key);
  expect(jobs()).toHaveLength(3);
  expect(jobs()[2]).toMatchObject({
    pagerSessionId: third.sourceId,
    pagerRevision: 1,
    title: "123 · 21/09/2026, 16:19",
  });
  const committed = [...documents.entries()];
  const restarted = new FirebaseBackend(backend.db);
  await restarted.ingest(
    [second, third],
    true,
    Date.parse(third.receivedAt) + 86_400_000,
  );
  expect([...documents.entries()]).toEqual(committed);
  await restarted.deleteMessage(first.sourceId);
  expect(documents.has(`pushSessions/${first.sourceId}`)).toBe(false);
  const afterDelete = [...documents.entries()];
  await restarted.ingest([first, second, third], false);
  expect([...documents.entries()]).toEqual(afterDelete);
});

test("out-of-order uploads preserve chronological history, including genuine repeated RICs", async () => {
  const { backend, documents } = database();
  const newer = page(120_000);
  const older = { ...page(), ric: 456 };
  const latest = page(360_000);
  await backend.ingest([newer, older, latest], false);
  expect(documents.get(`messages/${newer.sourceId}`)?.receptions).toEqual(
    [older, newer, latest].map((item) => ({
      ric: item.ric,
      time: item.receivedAt,
    })),
  );
  expect(
    [...documents.keys()].filter((path) => path.startsWith("messages/")),
  ).toHaveLength(1);
});

test("each saved reception carries only its own mapping's unit name", async () => {
  const { backend, documents } = database();
  documents.set("ricUnits/123", { ric: 123, unitName: "  PGD Golo  " });
  documents.set("ricUnits/789", { ric: 789, unitName: "PGD Unrelated" });
  const first = page();
  const second = { ...page(20_000), ric: 456 };
  const echo = page(30_000);
  documents.set("ricUnits/456", { unitName: " " });
  await backend.ingest([first, second, echo], false);
  expect(documents.get(`messages/${first.sourceId}`)?.receptions).toEqual([
    { ric: 123, time: first.receivedAt, unitName: "PGD Golo" },
    { ric: 456, time: second.receivedAt },
  ]);
});

test("same-RIC echoes add no receptions or jobs, while different RICs and later paging remain", async () => {
  const { backend, documents } = database();
  documents.set("users/device", { approved: true, expoPushToken: "token" });
  const first = page();
  const echo = page(60_000);
  const anotherRic = { ...page(1_293), ric: 456 };
  const anotherEcho = { ...page(61_293), ric: 456 };
  await backend.ingest([first, anotherRic], true, Date.parse(first.receivedAt));
  const committed = [...documents.entries()];
  await backend.ingest(
    [echo, anotherEcho],
    true,
    Date.parse(anotherEcho.receivedAt),
  );
  await new FirebaseBackend(backend.db).ingest([echo, anotherEcho], false);
  expect([...documents.entries()]).toEqual(committed);
  const later = page(60_001);
  await backend.ingest([later], true, Date.parse(later.receivedAt));
  expect(documents.get(`messages/${first.sourceId}`)?.receptions).toEqual(
    [first, anotherRic, later].map((item) => ({
      ric: item.ric,
      time: item.receivedAt,
    })),
  );
  expect(
    [...documents.keys()].filter((path) => path.startsWith("pushJobs/")),
  ).toHaveLength(2);
  backend.users.stop();
});

test("legacy echoes do not suppress later pagings and are removed on the next saved reception", async () => {
  const { backend, documents } = database();
  const original = page();
  await backend.ingest([original], false);
  const path = `messages/${original.sourceId}`;
  documents.get(path)!.receptions = [original, page(45_000)].map((item) => ({
    ric: item.ric,
    time: item.receivedAt,
  }));
  const later = page(90_000);
  await backend.ingest([later], false);
  expect(documents.get(path)?.receptions).toEqual(
    [original, later].map((item) => ({ ric: item.ric, time: item.receivedAt })),
  );
  expect(
    [...documents.keys()].filter((key) => key.startsWith("messages/")),
  ).toEqual([path]);
  const committed = [...documents.entries()];
  await new FirebaseBackend(backend.db).ingest([page(45_000), later], false);
  expect([...documents.entries()]).toEqual(committed);
});

test("a canonical source retry is still ignored after its echo timestamp was cleaned up", async () => {
  const { backend, documents } = database();
  const original = page();
  const earlier = { ric: original.ric, time: page(-15_000).receivedAt };
  const path = `messages/${original.sourceId}`;
  documents.set(path, {
    function: original.function,
    type: original.type,
    content: "ŠOLA GOLO",
    receptions: [earlier],
  });
  const before = [...documents.entries()];
  await backend.ingest([original], false);
  expect([...documents.entries()]).toEqual(before);
  await expect(
    backend.ingest(
      [{ ...original, receivedAt: page(61_000).receivedAt }],
      false,
    ),
  ).rejects.toThrow("conflicting content");
});

test("a delayed upload from an older session cannot restart current SPIN work", async () => {
  const { backend, documents } = database();
  const recent = page(360_000);
  const now = Date.parse(recent.receivedAt);
  await backend.ingest([recent], true, now);
  const path = `spinJobs/${recent.sourceId}`;
  const claimed = {
    ...documents.get(path),
    attempts: 1,
    leaseUntil: now + 60_000,
  };
  documents.set(path, claimed);
  await backend.ingest([page()], true, now);
  expect(documents.get(path)).toEqual(claimed);
  expect(documents.get(`messages/${recent.sourceId}`)?.receptions).toHaveLength(
    2,
  );
  backend.users.stop();
});

test("ready incident results survive a later paging session", async () => {
  const { backend, documents } = database();
  const first = page();
  await backend.ingest([first], true, Date.parse(first.receivedAt));
  const ref = `spinJobs/${first.sourceId}`;
  documents.set(ref, {
    ...documents.get(ref),
    state: "ready",
    result: { id: "paid-result" },
  });
  const paid = documents.get(ref);
  const later = page(360_000);
  await backend.ingest([later], true, Date.parse(later.receivedAt));
  expect(documents.get(ref)?.state).toBe("ready");
  expect(documents.get(ref)?.result).toEqual(paid?.result);
  expect(documents.get(ref)?.attempts).toBe(paid?.attempts);
  expect(documents.get(ref)?.reviewAfterPublish).toBe(true);
});

test("out-of-order receptions do not alert a paging session twice", async () => {
  for (const offsets of [
    [1_000, 0],
    [0, 240_000, 181_000],
  ]) {
    const { backend, documents } = database();
    documents.set("users/device", {
      approved: true,
      expoPushToken: "ExponentPushToken[test]",
    });
    for (const offset of offsets) {
      const reception = page(offset);
      await backend.ingest(
        [reception],
        true,
        Date.parse(page(Math.max(...offsets)).receivedAt),
      );
    }
    expect(
      [...documents.keys()].filter((path) => path.startsWith("pushJobs/")),
    ).toHaveLength(offsets.length - 1);
  }
});

test("imports suppress all jobs, expiry suppresses push, and tone/empty pages skip inference", async () => {
  const { backend, documents } = database();
  documents.set("users/device", {
    expoPushToken: "ExponentPushToken[test]",
    approved: true,
  });
  await backend.ingest([page()], false, Date.parse(page().receivedAt));
  expect(
    [...documents.keys()].filter((key) => key.includes("Jobs/")),
  ).toHaveLength(0);
  const expired = { ...page(40_000), content: "Expired" };
  await backend.ingest(
    [expired],
    true,
    Date.parse(expired.receivedAt) + 300_000,
  );
  expect(
    [...documents.keys()].filter((key) => key.startsWith("pushJobs/")),
  ).toHaveLength(0);
  expect(documents.has(`locationJobs/${expired.sourceId}`)).toBe(true);
  expect(documents.has(`spinJobs/${expired.sourceId}`)).toBe(true);
  const tone = { ...page(80_000), type: "tone" as const, content: "" };
  const empty = { ...page(120_000), content: "<EOT><NUL>" };
  await backend.ingest([tone, empty], true, Date.parse(tone.receivedAt));
  expect(documents.has(`locationJobs/${tone.sourceId}`)).toBe(false);
  expect(documents.has(`locationJobs/${empty.sourceId}`)).toBe(false);
  expect(documents.has(`spinJobs/${tone.sourceId}`)).toBe(false);
  expect(documents.has(`spinJobs/${empty.sourceId}`)).toBe(false);
  expect(
    [...documents.keys()].filter((key) => key.startsWith("pushJobs/")),
  ).toHaveLength(1);
});

test.each(["Reception00000000001", "00000000-0000-4000-8000-000000000001"])(
  "a lost commit acknowledgement reuses the persisted message ID %s and its jobs",
  async (sourceId) => {
    const { backend, documents, loseAcknowledgement } = database();
    documents.set("users/device", {
      expoPushToken: "ExponentPushToken[test]",
      approved: true,
    });
    const reception = { ...page(), sourceId };
    loseAcknowledgement(true);
    await expect(
      backend.ingest([reception], true, Date.parse(reception.receivedAt)),
    ).rejects.toThrow("Commit acknowledgement lost");
    expect(documents.has(`messages/${sourceId}`)).toBe(true);
    expect(documents.has(`spinJobs/${sourceId}`)).toBe(true);
    const committed = [...documents.entries()];
    loseAcknowledgement(false);
    await backend.ingest([reception], true, Date.parse(reception.receivedAt));
    expect([...documents.entries()]).toEqual(committed);
  },
);

test("devices share one bounded push job per message and reception retries do not fan out twice", async () => {
  const { backend, documents } = database();
  for (const uid of ["one", "two"]) {
    documents.set(`users/${uid}`, {
      expoPushToken: `ExponentPushToken[${uid}]`,
      approved: true,
    });
  }
  const first = page();
  const second = { ...page(1), content: "Different call" };
  await backend.ingest([first, second], true, Date.parse(first.receivedAt));
  const pushes = [...documents.entries()].filter(([path]) =>
    path.startsWith("pushJobs/"),
  );
  expect(pushes).toHaveLength(2);
  for (const [path] of pushes)
    expect(path).toMatch(/^pushJobs\/[A-Za-z0-9]{20}$/);
  expect(pushes.map(([, fields]) => fields.messageId)).toEqual([
    first.sourceId,
    second.sourceId,
  ]);
  for (const [, fields] of pushes)
    expect(
      (fields.recipients as { deviceId: string }[]).map(
        (recipient) => recipient.deviceId,
      ),
    ).toEqual(["one", "two"]);
  expect(documents.get(`locationJobs/${first.sourceId}`)?.messageId).toBe(
    first.sourceId,
  );
  const committed = [...documents.entries()];
  await backend.ingest([first, second], true, Date.parse(first.receivedAt));
  expect([...documents.entries()]).toEqual(committed);
});

test("251 push recipients require three jobs and no user query in the ingest transaction", async () => {
  const { backend, documents } = database();
  for (let index = 0; index < 251; index++)
    documents.set(`users/${index}`, {
      approved: true,
      expoPushToken: `ExponentPushToken[${index}]`,
    });
  const reception = page();
  await backend.ingest([reception], true, Date.parse(reception.receivedAt));
  const jobs = [...documents.entries()].filter(([path]) =>
    path.startsWith("pushJobs/"),
  );
  expect(jobs.map(([, job]) => (job.recipients as object[]).length)).toEqual([
    100, 100, 51,
  ]);
});

test("one thousand RIC mappings publish as flat documents and empty imports clear them", async () => {
  const { backend, documents, fail } = database();
  documents.set("ricUnits/_placeholder", { placeholder: true });
  const units = Array.from({ length: 1000 }, (_, ric) => ({
    ric,
    unitName: `Unit ${ric}`,
  }));
  await backend.syncRicUnits(units);
  expect(documents.size).toBe(1000);
  expect(documents.has("ricUnits/_placeholder")).toBe(false);
  expect(documents.get("ricUnits/999")).toEqual(units[999]);
  const committed = [...documents.entries()];
  fail(true);
  await expect(backend.syncRicUnits([])).rejects.toThrow(
    "Commit not acknowledged",
  );
  expect([...documents.entries()]).toEqual(committed);
  fail(false);
  await backend.syncRicUnits([]);
  expect(documents.size).toBe(0);
});

test("RIC import updates and clears reception names without replacing event data", async () => {
  const { backend, documents } = database();
  const first = { ric: 123, time: page().receivedAt };
  const second = { ric: 456, time: page(10_000).receivedAt };
  const event = {
    content: "Original pager",
    location: "Golo",
    spinEventId: "linked",
  };
  documents.set("messages/example", { ...event, receptions: [first, second] });
  await backend.syncRicUnits([
    { ric: 123, unitName: "Old name" },
    { ric: 456, unitName: "Removed unit", region: "Celje" },
  ]);
  expect(documents.get("messages/example")?.receptions).toEqual([
    { ...first, unitName: "Old name" },
    { ...second, unitName: "Removed unit", region: "Celje" },
  ]);
  expect(await backend.syncRicUnits([{ ric: 123, unitName: "New name" }])).toBe(
    1,
  );
  expect(documents.get("ricUnits/123")).toEqual({
    ric: 123,
    unitName: "New name",
  });
  expect(documents.has("ricUnits/456")).toBe(false);
  expect(documents.get("messages/example")).toEqual({
    ...event,
    receptions: [{ ...first, unitName: "New name" }, second],
    updatedAt: FieldValue.serverTimestamp(),
  });
});

test("event refresh skips deletion markers and up-to-date names and visits later pages", async () => {
  const { backend, documents } = database();
  const time = page().receivedAt;
  const named = { ric: 123, time, unitName: "PGD Golo" };
  const current = { receptions: [named], updatedAt: Timestamp.fromMillis(1) };
  const deleted = { receptions: [{ ric: 123, time }], deleted: true };
  documents.set("ricUnits/123", { unitName: "PGD Golo" });
  documents.set("messages/deleted", deleted);
  for (let i = 0; i < 100; i++) documents.set(`messages/current-${i}`, current);
  documents.set("messages/unnamed", { receptions: [{ ric: 123, time }] });

  expect(await backend.refreshEventUnitNames()).toBe(1);
  expect(documents.get("messages/unnamed")).toEqual({
    receptions: [named],
    updatedAt: FieldValue.serverTimestamp(),
  });
  expect(documents.get("messages/current-0")).toBe(current);
  expect(documents.get("messages/deleted")).toBe(deleted);
  expect(await backend.refreshEventUnitNames()).toBe(0);
});

test.each(["../message", "", "23", "invalid-ID-of-20-char"])(
  "invalid message ID %s is rejected before any writes",
  async (sourceId) => {
    const { backend, documents } = database();
    await expect(backend.ingest([{ ...page(), sourceId }])).rejects.toThrow(
      "Invalid pager reception",
    );
    expect(documents.size).toBe(0);
  },
);

test("approval changes preserve the user's token and label, and optional labels are saved", async () => {
  const { backend, documents } = database();
  const token = "ExponentPushToken[test]";
  documents.set("users/device", {
    expoPushToken: token,
    label: "Existing device",
    approved: false,
  });
  await backend.setMember("device", true);
  expect(documents.get("users/device")).toEqual({
    expoPushToken: token,
    label: "Existing device",
    approved: true,
  });
  await backend.setMember("device", false, "  [DEV] Android Emulator  ");
  expect(documents.get("users/device")).toEqual({
    expoPushToken: token,
    label: "[DEV] Android Emulator",
    approved: false,
  });
  await backend.setMember("device", true, "   ");
  await backend.setMember("history-only", true, "History only");
  expect(await backend.devices()).toEqual([
    {
      uid: "device",
      approved: true,
      label: "[DEV] Android Emulator",
      expoPushToken: token,
    },
    {
      uid: "history-only",
      approved: true,
      label: "History only",
      expoPushToken: null,
    },
  ]);
});

test("a service account from another project is rejected before SDK initialization", async () => {
  const directory = await mkdtemp(join(tmpdir(), "subpager-firebase-"));
  const serviceAccountPath = join(directory, "account.json");
  try {
    await Bun.write(
      serviceAccountPath,
      JSON.stringify({ project_id: "another-project" }),
    );
    await expect(
      FirebaseBackend.open({
        projectId: "expected-project",
        serviceAccountPath,
      }),
    ).rejects.toThrow("does not match");
  } finally {
    await rm(directory, { recursive: true });
  }
});
