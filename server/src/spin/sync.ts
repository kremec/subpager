import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Firestore } from "firebase-admin/firestore";

import { SPIN_MATCHING_HORIZON } from "@/pager/event-job";
import { schedule } from "@/schedule";
import { fetchIncidentIds, fetchReport } from "@/spin/client";
import { watchSpin } from "@/spin/live";
import { syncSpinReport } from "@/spin/publish";
import { readCache, writeJson } from "@/storage";
import {
  cachedReport,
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
  for (const report of readCache(cachePath, cachedReport))
    cached.set(report.id, report);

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
      writeJson(cachePath, [...cached.values()]);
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
      queue(cached.keys());
      queue(await fetchIncidentIds(url, abort.signal));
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

  function queue(ids: Iterable<string>) {
    for (const id of ids)
      defer({ id, due: Date.now(), attempts: briefRetries });
  }

  // Keep a newer notice.
  function defer(read: PendingRead) {
    if (!pending.has(read.id)) pending.set(read.id, read);
  }

  // The newest read goes first, so live notices don't wait for a full refresh.
  function nextRead() {
    return [...pending.values()]
      .filter((read) => read.due <= Date.now())
      .sort((a, b) => b.due - a.due)[0];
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
