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
  // Reports that were not read yet have only an ID.
  const entry = z.union([cachedReport, z.object({ id: z.string() })]);
  for (const report of readCache(cachePath, entry)) {
    if ("observedAt" in report) cached.set(report.id, report);
    queue(report.id);
  }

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
      save();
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

  function save() {
    const unread = [...pending.keys()].filter((id) => !cached.has(id));
    writeJson(cachePath, [...cached.values(), ...unread.map((id) => ({ id }))]);
  }

  async function run(onChange: () => void) {
    const failure = await refresh();
    save();
    if (changed) {
      await publish();
      onChange();
    }
    if (failure) throw failure;
  }

  // Read everything that is due before publishing, even if some reads fail.
  async function refresh() {
    const started = Date.now();
    let failure: unknown;
    if (pollAt <= started) {
      pollAt = started + pollInterval;
      // Compare with peers even if SPIN has no updates.
      changed = true;
      cached.keys().forEach(queue);
      try {
        (await fetchIncidentIds(url, abort.signal)).forEach(queue);
      } catch (error) {
        failure = error;
        pollAt = Math.min(pollAt, Date.now() + retryDelay);
      }
    }

    for (let read = nextRead(started); read; read = nextRead(started)) {
      const { id, attempts } = read;
      const brief = attempts < briefRetries;
      let report;
      let retry;
      try {
        report = await fetchReport(id, abort.signal);
        retry = !report && brief;
      } catch (error) {
        abort.signal.throwIfAborted();
        failure = error;
        retry = attempts < maxRetries;
      }
      // A newer notice arrived during the request. Read the report again.
      if (pending.get(id) !== read) continue;
      if (report) update(report);
      const due = Date.now() + (brief ? 5000 : retryDelay);
      if (retry) pending.set(id, { id, due, attempts: attempts + 1 });
      else pending.delete(id);
    }
    return failure;
  }

  // Live notices don't wait for a full refresh. Failed reads wait for the next
  // run, so an outage can't hold up matching.
  function nextRead(started: number) {
    const due = [...pending.values()].filter(
      (read) => read.due <= (read.attempts ? started : Date.now()),
    );
    return due.find((read) => !read.attempts) ?? due[0];
  }

  function queue(id: string) {
    if (!pending.has(id))
      pending.set(id, { id, due: 0, attempts: briefRetries });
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
