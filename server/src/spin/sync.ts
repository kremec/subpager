import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Firestore } from "firebase-admin/firestore";
import { z } from "zod";

import { SPIN_MATCHING_HORIZON } from "@/pager/event-job";
import { schedule } from "@/schedule";
import { fetchIncidentIds, fetchReport } from "@/spin/client";
import { watchSpin } from "@/spin/live";
import { syncSpinReport } from "@/spin/publish";
import { readCache, writeJson } from "@/storage";
import {
  spinReport,
  type CachedReport,
  type CatalogEntry,
  type SpinReport,
} from "@/types/spin/catalog";

const pollInterval = 3_600_000;
const retryDelay = 300_000;
const briefRetries = 2;
// About a day. The feed and cache queue their reports again every hour.
const maxRetries = 300;

interface PendingRead {
  id: string;
  due: number;
  attempts: number;
}

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function createSpinSync(db: Firestore, url: string, cachePath: string) {
  const catalog = { reports: [] as CatalogEntry[], revision: "" };
  const cached = new Map<string, CachedReport>();
  const pending = new Map<string, PendingRead>();
  for (const { id } of readCache(cachePath, z.object({ id: z.string() })))
    queue(id);

  const abort = new AbortController();
  let pollAt = 0;
  let changed = true;

  function next() {
    // Retry a failed publication.
    if (changed) return { at: 0 };
    const due = [...pending.values()].map((read) => read.due);
    return { at: Math.min(pollAt, ...due) };
  }

  function start(group: number, onChange: () => void) {
    const timer = schedule("SPIN sync", next, () => run(onChange));
    timer.wake();

    function recover() {
      pollAt = 0;
      timer.wake();
    }

    function notify(id: string) {
      // Group repeated notices for the same incident.
      pending.set(id, { id, due: Date.now() + 1000, attempts: 0 });
      timer.wake();
    }

    const disconnect = group
      ? watchSpin(group, { recover, notify })
      : undefined;
    return () => {
      disconnect?.();
      abort.abort();
      return timer.stop();
    };
  }

  async function run(onChange: () => void) {
    try {
      await refresh();
    } finally {
      // An outage must not hold up matching against the reports already read.
      const ids = new Set([...cached.keys(), ...pending.keys()]);
      writeJson(
        cachePath,
        [...ids].map((id) => ({ id })),
      );
      if (changed && !abort.signal.aborted) {
        await publish();
        onChange();
      }
    }
  }

  async function refresh() {
    if (pollAt <= Date.now()) {
      pollAt = Date.now() + retryDelay;
      // Compare with peers even if SPIN has no updates.
      changed = true;
      cached.keys().forEach(queue);
      (await fetchIncidentIds(url, abort.signal)).forEach(queue);
      pollAt = Date.now() + pollInterval;
    }

    for (let read = nextRead(); read; read = nextRead()) {
      const { id, attempts } = read;
      pending.delete(id);
      const delay = attempts < briefRetries ? 5000 : retryDelay;
      const retry = { id, due: Date.now() + delay, attempts: attempts + 1 };
      try {
        const report = await fetchReport(id, abort.signal);
        if (report) update(report);
        else if (attempts < briefRetries) defer(retry);
      } catch (error) {
        if (attempts < maxRetries) defer(retry);
        throw error;
      }
    }
  }

  function queue(id: string) {
    defer({ id, due: Date.now(), attempts: briefRetries });
  }

  // Keep a newer notice.
  function defer(read: PendingRead) {
    if (!pending.has(read.id)) pending.set(read.id, read);
  }

  // Live notices don't wait for a full refresh. Failed reads go to the back.
  function nextRead() {
    const due = [...pending.values()]
      .filter((read) => read.due <= Date.now())
      .sort((a, b) => a.due - b.due);
    return due.find((read) => read.attempts < briefRetries) ?? due[0];
  }

  function update(report: SpinReport) {
    const previous = cached.get(report.id);
    cached.set(report.id, { ...report, observedAt: Date.now() });
    if (!previous || !isDeepStrictEqual(spinReport.parse(previous), report))
      changed = true;
  }

  async function publish() {
    const cutoff = new Date(Date.now() - SPIN_MATCHING_HORIZON).toISOString();
    for (const [id, { eventAt }] of cached)
      if (eventAt < cutoff) cached.delete(id);

    const published = await db
      .collection("spinEvents")
      .where("eventAt", ">=", cutoff)
      .get();
    for (const doc of published.docs) {
      const local = cached.get(doc.id);
      if (local)
        cached.set(doc.id, await syncSpinReport(doc, local, catalog.revision));
    }

    const events = [...cached.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((report) => spinReport.parse(report));
    catalog.reports = events.map((event) => ({ event, hash: hash(event) }));
    catalog.revision = hash(events);
    changed = false;
  }

  return { catalog, start };
}
