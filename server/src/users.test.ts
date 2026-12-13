import { expect, jest, test } from "bun:test";
import { TestFirestore, usersFixture } from "../test/jobs";
import { FirestoreUsers } from "./users";

test("downtime recipients require a boolean opt-in, approval and a push token", () => {
  const store = new TestFirestore();
  for (const [id, preference] of [
    ["enabled", true],
    ["disabled", false],
    ["string", "true"],
    ["number", 1],
  ] as const)
    store.put(`users/${id}`, {
      approved: true,
      expoPushToken: `token-${id}`,
      notifyDowntime: preference,
      showTestMessages: false,
      showVajaMessages: false,
    });
  store.put("users/missing", {
    approved: true,
    expoPushToken: "token-missing",
  });
  store.put("users/unapproved", {
    approved: false,
    expoPushToken: "token-unapproved",
    notifyDowntime: true,
  });
  store.put("users/no-token", {
    approved: true,
    notifyDowntime: true,
  });
  store.put("users/empty-token", {
    approved: true,
    expoPushToken: "",
    notifyDowntime: true,
  });
  const users = usersFixture(store);
  const downtimeRecipients = users.recipients("downtime", "TeSt VaJa");
  expect(downtimeRecipients.map((user) => user.deviceId)).toEqual(["enabled"]);
  expect(
    users.authorized(downtimeRecipients[0]!, "downtime", "TeSt VaJa"),
  ).toBe(true);
  expect(users.recipients().map((user) => user.deviceId)).toEqual([
    "enabled",
    "disabled",
    "string",
    "number",
    "missing",
  ]);
  users.stop();
});

test("user listener failures reject readiness and require a fresh snapshot after reconnect", async () => {
  const store = new TestFirestore();
  store.initialUsers = false;
  jest.useFakeTimers();
  const users = new FirestoreUsers(store.db);
  try {
    const ready = users.ready();
    const first = store.listeners[0]!;
    first.error(new Error("User listener disconnected"));
    await expect(ready).rejects.toThrow("disconnected");
    await expect(users.ready()).rejects.toThrow("disconnected");
    jest.advanceTimersByTime(30_000);
    const refreshed = users.ready();
    expect(store.listeners).toHaveLength(2);
    expect(() => users.recipients()).toThrow("disconnected");
    store.publishUsers();
    await refreshed;
    expect(users.recipients()).toEqual([]);
    users.stop();
    store.listeners[1]!.next({ docs: [] });
    store.listeners[1]!.error(new Error("User listener disconnected"));
    expect(() => users.recipients()).toThrow("disconnected");
    await expect(users.ready()).rejects.toThrow("stopped");
  } finally {
    users.stop();
    jest.useRealTimers();
  }
});
