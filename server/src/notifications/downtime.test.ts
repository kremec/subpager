import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { Timestamp } from "firebase-admin/firestore";
import { now, TestFirestore, usersFixture } from "../../test/jobs";
import type { RadioState } from "../radio";
import { ReceptionMonitor } from "./downtime";

beforeEach(() => setSystemTime(now));
afterEach(() => setSystemTime());

const down: RadioState = {
  state: "restarting",
  error: "No supported devices found",
  lastAudioAt: null,
  lastCallAt: null,
  restartCount: 1,
};

test("a peer or radio-free worker alerts maintainers once after five missed minutes and recovery rearms it", async () => {
  const store = new TestFirestore();
  for (const id of ["owner", "second", "regular"])
    store.put(`users/${id}`, {
      approved: true,
      expoPushToken: id,
      maintainer: id !== "regular",
      disabledRegions: ["unknown"],
    });
  const users = usersFixture(store);
  const east = new ReceptionMonitor(store.db, users, "east");
  const west = new ReceptionMonitor(store.db, users, "west");
  const observer = new ReceptionMonitor(store.db, users);
  const audio = () => ({
    ...down,
    state: "running" as const,
    error: null,
    lastAudioAt: new Date().toISOString(),
  });
  const alerts = () =>
    [...store.docs].filter(([key]) => key.startsWith("pushJobs/"));
  await east.check(audio());
  setSystemTime(now + 60_000);
  await east.check(audio());
  setSystemTime(now + 359_999);
  await west.check(audio());
  expect(alerts()).toHaveLength(0);
  setSystemTime(now + 360_000);
  await observer.check(undefined);
  expect(store.docs.has("receiverHealth/main")).toBe(false);
  expect(alerts()).toHaveLength(1);
  const [key, alert] = alerts()[0]!;
  expect(alert.title).toContain("east");
  expect(alert.recipients).toMatchObject([
    { deviceId: "owner" },
    { deviceId: "second" },
  ]);
  setSystemTime(now + 420_000);
  await west.check(audio());
  expect(alerts()).toHaveLength(1);
  await east.check(down);
  expect(alerts()).toHaveLength(1);
  await east.check(audio());
  expect(store.docs.get(key)?.expiresAt).toBe(Date.now());
  await new ReceptionMonitor(store.db, users, "east").check(audio());
  expect(alerts()).toHaveLength(2);
  expect(alerts()[1]![1]).toMatchObject({
    kind: "downtime",
    title: "Subpager reception restored: east",
    recipients: [{ deviceId: "owner" }, { deviceId: "second" }],
  });
  setSystemTime(now + 720_000);
  await west.check(audio());
  expect(alerts()).toHaveLength(3);
  users.stop();
});

test("a receiver that loses audio then power escalates once and recovers once", async () => {
  const store = new TestFirestore();
  store.put("users/owner", {
    approved: true,
    expoPushToken: "owner",
    maintainer: true,
  });
  const users = usersFixture(store);
  const monitor = new ReceptionMonitor(store.db, users, "east");
  const peer = new ReceptionMonitor(store.db, users);
  await monitor.check(down);
  setSystemTime(now + 120_000);
  await monitor.check(down);
  setSystemTime(now + 420_000);
  await peer.check();
  await peer.check();
  await monitor.check({
    ...down,
    state: "running",
    lastAudioAt: new Date().toISOString(),
    error: null,
  });
  expect(
    [...store.docs.values()].flatMap((job) => (job.title ? [job.title] : [])),
  ).toEqual([
    "Subpager reception is down: east",
    "Subpager receiver offline: east",
    "Subpager reception restored: east",
  ]);
  users.stop();
});

test("a disconnected user listener does not stop heartbeats or discard recovery", async () => {
  const store = new TestFirestore();
  store.put("users/owner", {
    approved: true,
    expoPushToken: "owner",
    maintainer: true,
  });
  const users = usersFixture(store);
  const monitor = new ReceptionMonitor(store.db, users);
  await monitor.check(down);
  setSystemTime(now + 120_000);
  await monitor.check(down);
  store.listeners[0]!.error(new Error("lost roster"));
  setSystemTime(now + 180_000);
  const radio = {
    ...down,
    state: "running" as const,
    lastAudioAt: new Date().toISOString(),
    error: null,
  };
  await monitor.check(radio);
  expect(store.docs.get("receiverHealth/main")?.lastSeen).toEqual(
    Timestamp.now(),
  );
  expect(store.docs.has(`pushJobs/reception-up-${now}-0`)).toBe(false);
  users.stop();
  const restored = usersFixture(store);
  await new ReceptionMonitor(store.db, restored).check(radio);
  expect(store.docs.has(`pushJobs/reception-up-${now}-0`)).toBe(true);
  restored.stop();
});

test("waits two minutes, targets opt-ins, and deduplicates across restarts and completed jobs", async () => {
  const store = new TestFirestore();
  store.put("users/owner", {
    approved: true,
    expoPushToken: "owner-token",
    notifyDowntime: true,
  });
  store.put("users/other", { approved: true, expoPushToken: "other-token" });
  const users = usersFixture(store);
  const monitor = new ReceptionMonitor(store.db, users);
  await monitor.check(down, now);
  await monitor.check(down, now + 119_999);
  expect(
    [...store.docs.keys()].filter((id) => id.startsWith("pushJobs/")),
  ).toHaveLength(0);
  await monitor.check(down, now + 120_000);
  const id = `pushJobs/reception-down-${now}-0`;
  expect(store.docs.get(id)).toMatchObject({
    kind: "downtime",
    recipients: [{ deviceId: "owner" }],
  });
  store.docs.delete(id);
  await new ReceptionMonitor(store.db, users).check(down, now + 180_000);
  expect(store.docs.has(id)).toBe(false);
  setSystemTime(now + 240_000);
  await monitor.check({
    ...down,
    state: "running",
    lastAudioAt: new Date().toISOString(),
    error: null,
  });
  expect(store.docs.get(`pushJobs/reception-up-${now}-0`)).toMatchObject({
    title: "Subpager reception restored: main",
    recipients: [{ deviceId: "owner" }],
  });
  users.stop();
});

test("fresh audio without pager calls is healthy, short gaps do not alert, and recovery expires unsent alerts", async () => {
  const store = new TestFirestore();
  store.put("users/owner", {
    approved: true,
    expoPushToken: "token",
    notifyDowntime: true,
  });
  const users = usersFixture(store);
  const monitor = new ReceptionMonitor(store.db, users);
  const healthy = (at: number) => ({
    ...down,
    state: "running" as const,
    error: null,
    lastAudioAt: new Date(at).toISOString(),
  });
  await monitor.check(healthy(now), now);
  await monitor.check(down, now + 30_000);
  await monitor.check(healthy(now + 60_000), now + 60_000);
  expect(
    [...store.docs.keys()].filter((id) => id.startsWith("pushJobs/")),
  ).toHaveLength(0);
  await monitor.check(down, now + 90_000);
  await monitor.check(down, now + 210_000);
  const id = `pushJobs/reception-down-${now + 90_000}-0`;
  expect(store.docs.has(id)).toBe(true);
  await monitor.check(healthy(now + 220_000), now + 220_000);
  expect(store.docs.get(id)?.expiresAt).toBe(now + 220_000);
  expect(store.docs.get("receiverHealth/main")).toMatchObject({
    outageSince: null,
    notified: false,
  });
  await monitor.check(down, now + 250_000);
  await monitor.check(down, now + 370_000);
  expect(store.docs.has(`pushJobs/reception-down-${now + 250_000}-0`)).toBe(
    true,
  );
  users.stop();
});

test("simultaneous receiver outages and recovery are independent", async () => {
  const store = new TestFirestore();
  store.put("users/owner", {
    approved: true,
    expoPushToken: "token",
    notifyDowntime: true,
  });
  const users = usersFixture(store);
  const main = new ReceptionMonitor(store.db, users);
  const east = new ReceptionMonitor(store.db, users, "east");
  for (const time of [now, now + 120_000]) {
    await main.check(down, time);
    await east.check(down, time);
  }
  const mainAlert = `pushJobs/reception-down-${now}-0`;
  const eastAlert = `pushJobs/reception-down-east-${now}-0`;
  expect(store.docs.get(eastAlert)?.title).toContain("east");
  const recovery = now + 150_000;
  await east.check(
    {
      ...down,
      state: "running",
      lastAudioAt: new Date(recovery).toISOString(),
      error: null,
    },
    recovery,
  );
  expect(store.docs.get(eastAlert)?.expiresAt).toBe(recovery);
  expect(store.docs.get(mainAlert)?.expiresAt).toBeGreaterThan(recovery);
  expect(store.docs.get("receiverHealth/east")?.notified).toBe(false);
  expect(store.docs.get("receiverHealth/main")?.notified).toBe("audio");
  users.stop();
});

test("an ongoing outage can alert after opt-in, and a failed commit does not lose the alert", async () => {
  const store = new TestFirestore();
  store.put("users/owner", { approved: true, expoPushToken: "token" });
  const users = usersFixture(store);
  const monitor = new ReceptionMonitor(store.db, users);
  await monitor.check(down, now);
  await monitor.check(down, now + 120_000);
  expect(store.docs.get("receiverHealth/main")?.notified).toBe(false);
  store.put("users/owner", {
    approved: true,
    expoPushToken: "token",
    notifyDowntime: true,
  });
  store.publishUsers();
  store.rejectWrite = (path) => path.startsWith("pushJobs/");
  await expect(monitor.check(down, now + 150_000)).rejects.toThrow(
    "Simulated Firestore write outage",
  );
  expect(store.docs.get("receiverHealth/main")?.notified).toBe(false);
  store.rejectWrite = undefined;
  await monitor.check(down, now + 180_000);
  expect(store.docs.has(`pushJobs/reception-down-${now}-0`)).toBe(true);
  users.stop();
});
