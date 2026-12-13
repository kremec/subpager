import {
  FieldValue,
  Timestamp,
  type Firestore,
} from "firebase-admin/firestore";
import type { LocationJob } from "../src/location";
import type { PushJob, PushRecipient } from "../src/notifications/delivery";
import { FirestoreUsers } from "../src/users";

type Data = Record<string, unknown>;
interface Reference {
  path: string;
  id: string;
}
interface Query {
  collection: string;
  field: string;
  value: unknown;
  operator: string;
}
interface Listener {
  name: string;
  next: (snapshot: { docs: ReturnType<TestFirestore["snapshot"]>[] }) => void;
  error: (error: Error) => void;
  closed: boolean;
}

// Only the SDK calls used by the jobs. No Firebase connection or credentials.
export class TestFirestore {
  docs = new Map<string, Data>();
  versions = new Map<string, Timestamp>();
  listeners: Listener[] = [];
  initialUsers = true;
  reads = 0;
  writes = 0;
  loseAcknowledgement = false;
  rejectWrite?: (path: string, patch: Data) => boolean;
  db = this as unknown as Firestore;

  put(path: string, value: Data) {
    if (Array.isArray(value.recipients))
      value = {
        ...value,
        recipients: value.recipients.map((recipient) => ({ ...recipient })),
      };
    this.docs.set(path, value);
    const previous = this.versions.get(path)?.toMillis() ?? 0;
    this.versions.set(path, Timestamp.fromMillis(previous + 1));
  }

  publishUsers(listeners = this.listeners) {
    const docs = [...this.docs.keys()]
      .filter((path) => path.startsWith("users/"))
      .map((path) => this.snapshot({ path, id: path.split("/")[1]! }));
    for (const listener of listeners)
      if (listener.name === "users" && !listener.closed)
        listener.next({ docs });
  }

  private query({ collection, field, operator, value }: Query) {
    const docs = [...this.docs.entries()]
      .filter(([path, data]) => {
        if (!path.startsWith(collection + "/")) return false;
        const actual = data[field];
        if (operator === "<=" || operator === ">=") {
          const left =
            actual instanceof Timestamp ? actual.toMillis() : String(actual);
          const right =
            value instanceof Timestamp ? value.toMillis() : String(value);
          return operator === "<=" ? left <= right : left >= right;
        }
        return actual === value;
      })
      .map(([path]) => this.snapshot({ path, id: path.split("/")[1]! }));
    return { docs };
  }

  collection(name: string) {
    const onSnapshot = (next: Listener["next"], error: Listener["error"]) => {
      const listener = { name, next, error, closed: false };
      this.listeners.push(listener);
      if (name === "users" && this.initialUsers) this.publishUsers([listener]);
      return () => {
        listener.closed = true;
      };
    };
    return {
      doc: (id: string) => {
        const ref = { id, path: `${name}/${id}` };
        return { ...ref, get: async () => this.snapshot(ref) };
      },
      onSnapshot,
      where: (field: string, operator: string, value: unknown) => ({
        collection: name,
        field,
        value,
        operator,
        onSnapshot,
        get: async () =>
          this.query({ collection: name, field, operator, value }),
      }),
    };
  }

  snapshot(ref: Reference) {
    const data = this.docs.get(ref.path);
    return {
      id: ref.id,
      ref: {
        ...ref,
        update: async (patch: Data) =>
          this.runTransaction(async (tx) => {
            tx.update(ref, patch);
          }),
      },
      exists: data !== undefined,
      updateTime: this.versions.get(ref.path),
      data: () => data,
      get: (field: string) => data?.[field],
    };
  }

  async runTransaction<T>(
    callback: (transaction: {
      get: (
        target: Reference | Query,
      ) => Promise<
        | ReturnType<TestFirestore["snapshot"]>
        | { docs: ReturnType<TestFirestore["snapshot"]>[] }
      >;
      getAll: (
        ...references: Reference[]
      ) => Promise<ReturnType<TestFirestore["snapshot"]>[]>;
      update: (reference: Reference, patch: Data) => void;
      create: (reference: Reference, patch: Data) => void;
      set: (reference: Reference, patch: Data) => void;
      delete: (reference: Reference) => void;
    }) => Promise<T>,
  ) {
    const writes: { reference: Reference; patch: Data; replace?: boolean }[] =
      [];
    const deletes: Reference[] = [];
    const result = await callback({
      get: async (target) => {
        this.reads++;
        if ("path" in target) return this.snapshot(target);
        return this.query(target);
      },
      getAll: async (...references) => {
        this.reads += references.length;
        return references.map((reference) => this.snapshot(reference));
      },
      update: (reference, patch) => {
        writes.push({ reference, patch });
      },
      create: (reference, patch) => {
        if (this.docs.has(reference.path)) throw new Error("Existing document");
        writes.push({ reference, patch });
      },
      set: (reference, patch) => {
        writes.push({ reference, patch, replace: true });
      },
      delete: (reference) => {
        deletes.push(reference);
      },
    });
    if (
      writes.some(({ reference, patch }) =>
        this.rejectWrite?.(reference.path, patch),
      )
    )
      throw new Error("Simulated Firestore write outage");
    for (const { reference, patch, replace } of writes) {
      const data = replace ? {} : { ...this.docs.get(reference.path) };
      for (const [key, value] of Object.entries(patch)) {
        if (value instanceof FieldValue && value.isEqual(FieldValue.delete()))
          delete data[key];
        else if (
          key === "lastSeen" &&
          value instanceof FieldValue &&
          value.isEqual(FieldValue.serverTimestamp())
        )
          data[key] = Timestamp.now();
        else data[key] = value;
      }
      this.put(reference.path, data);
    }
    this.writes += writes.length;
    for (const reference of deletes) this.docs.delete(reference.path);
    if (this.loseAcknowledgement)
      throw new Error("Commit acknowledgement lost");
    return result;
  }
}

export const now = 1_800_000_000_000;

export function pushFixture(
  store: TestFirestore,
  id = "push",
  overrides: Partial<PushJob> = {},
  recipientOverrides: Partial<PushRecipient> = {},
) {
  store.put(`users/${id}`, {
    expoPushToken: `token-${id}`,
    approved: true,
    label: `Device ${id}`,
  });
  const job: PushJob = {
    active: true,
    state: "pending",
    messageId: "message",
    recipients: [
      {
        deviceId: id,
        expoPushToken: `token-${id}`,
        tokenUpdatedAt: store.versions.get(`users/${id}`)!,
        state: "pending",
        nextAttempt: now,
        attempts: 0,
        ...recipientOverrides,
      },
    ],
    title: "0790793 · 08/10/2026, 08:57",
    body: "VAJA GORI V ŠOLI GOLO.",
    expiresAt: now + 300_000,
    nextAttempt: now,
    attempts: 0,
    leaseUntil: 0,
    ...overrides,
  };
  store.put(`pushJobs/${id}`, { ...job });
}

export function locationFixture(
  store: TestFirestore,
  id = "location",
  overrides: Partial<LocationJob> = {},
) {
  const job: LocationJob = {
    active: true,
    state: "pending",
    messageId: id,
    content: "GORI V ŠOLI GOLO.",
    nextAttempt: now,
    attempts: 0,
    failures: 0,
    leaseUntil: 0,
    ...overrides,
  };
  store.put(`locationJobs/${id}`, { ...job });
  store.put(`messages/${id}`, { content: job.content, duplicateOf: null });
}

export function usersFixture(store: TestFirestore) {
  const users = new FirestoreUsers(store.db);
  void users.ready();
  return users;
}
