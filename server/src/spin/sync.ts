import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Firestore } from "firebase-admin/firestore";
import { z } from "zod";

import { watchQuery } from "@/firestore/watch-query";
import { spinCutoff } from "@/pager/event-job";
import { schedule } from "@/schedule";
import { fetchIncidentIds, fetchReport } from "@/spin/client";
import { watchSpin } from "@/spin/live";
import { publishReports } from "@/spin/publish";
import { readCache, writeJson } from "@/storage";
import {
  cachedReport,
  spinReport,
  type CachedReport,
  type CatalogEntry,
} from "@/types/spin/catalog";

const cachePath = "data/spin-candidates.json";
const pollInterval = 3_600_000;
const retryDelay = 300_000;
const briefRetries = 2;
// About a day. The feed and catalog queue their reports again every hour.
const maxRetries = 300;

interface PendingRead {
  id: string;
  due: number;
  attempts: number;
}

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function createSpinSync(db: Firestore, url: string) {
  const catalog = { reports: [] as CatalogEntry[], revision: "" };
  // Keep only unread IDs and unpublished observations on disk.
  const unsent = new Map<string, CachedReport>();
  const pending = new Map<string, PendingRead>();
  const entry = z.union([cachedReport, z.object({ id: z.string() })]);
  let saved: z.infer<typeof entry>[] | undefined;
  for (const report of readCache(cachePath, entry)) {
    if ("observedAt" in report) unsent.set(report.id, report);
    queue(report.id);
  }

  const abort = new AbortController();
  // Give the initial snapshot a chance to identify known feed IDs. Still
  // capture new IDs locally when Firestore is unavailable.
  let pollAt = Date.now() + 5000;
  let refreshAt = Infinity;
  let readSinceReconnect: Set<string> | undefined;
  const events = db.collection("spinEvents");

  function next() {
    // Retry a failed publication.
    if (unsent.size) return { at: 0 };
    const due = [...pending.values()].map((read) => read.due);
    return { at: Math.min(pollAt, refreshAt, ...due) };
  }

  function start(groups: number[], onChange: () => void) {
    const timer = schedule("SPIN sync", next, run);
    const unsubscribe = watchQuery(
      "SPIN catalog",
      events.where("eventAt", ">=", spinCutoff()),
      (docs) => {
        const since = spinCutoff();
        // Only compete for the hourly refresh once we have the whole catalog.
        if (!catalog.revision) {
          refreshAt = 0;
          pollAt = 0;
        }
        const reports = docs
          .flatMap((doc) => {
            const report = spinReport.safeParse(doc.data()).data;
            return report && report.eventAt >= since ? [report] : [];
          })
          .sort((a, b) => a.id.localeCompare(b.id));
        catalog.reports = reports.map((event) => ({
          event,
          hash: hash(event),
        }));
        catalog.revision = hash(reports);
        timer.wake();
        onChange();
      },
    );
    timer.wake();

    let connected = false;
    function recover() {
      // The initial poll already covers the first connection. On reconnect
      // also catch up on corrections that the live channel may have missed.
      if (!connected) {
        connected = true;
        if (!catalog.revision) return;
      } else {
        readSinceReconnect = new Set();
      }
      pollAt = 0;
      timer.wake();
    }

    function notify(id: string) {
      // Group repeated notices for the same incident.
      pending.set(id, { id, due: Date.now() + 1000, attempts: 0 });
      save();
      timer.wake();
    }

    const disconnect = groups.length
      ? watchSpin(groups, { recover, notify })
      : undefined;
    return () => {
      unsubscribe();
      disconnect?.();
      abort.abort();
      return timer.stop();
    };
  }

  // Share the expensive detail sweep, not the live channel or RSS discovery.
  // No permanent owner: any receiver can claim the next hour.
  async function claimRefresh() {
    const ref = db.collection("spinSync").doc("catalog");
    return db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      const now = Date.now();
      const next = current.get("nextRefresh");
      if (next > now) return { at: next, claimed: false };
      const at = now + pollInterval;
      tx.set(ref, { nextRefresh: at });
      return { at, claimed: true };
    });
  }

  function save() {
    const unread = [...pending.keys()].filter((id) => !unsent.has(id));
    const snapshot = [...unsent.values(), ...unread.map((id) => ({ id }))];
    if (isDeepStrictEqual(snapshot, saved)) return;
    // A directory sync can fail after the rename has replaced the old cache.
    saved = undefined;
    writeJson(cachePath, snapshot);
    saved = snapshot;
  }

  async function run() {
    const started = Date.now();
    let failure: unknown;
    let claimed = false;
    if (refreshAt <= started) {
      try {
        const result = await claimRefresh();
        refreshAt = result.at;
        claimed = result.claimed;
        if (claimed) {
          const since = spinCutoff();
          for (const { event } of catalog.reports)
            if (event.eventAt >= since) queue(event.id);
          save();
        }
      } catch (error) {
        failure = error;
        refreshAt = Date.now() + retryDelay;
      }
    }
    if (pollAt <= started) {
      pollAt = started + pollInterval;
      const recent = readSinceReconnect;
      readSinceReconnect = undefined;
      try {
        const ids = await fetchIncidentIds(url, abort.signal);
        const known = new Set(catalog.reports.map(({ event }) => event.id));
        for (const id of ids)
          if (recent ? !recent.has(id) : !known.has(id)) queue(id);
        save();
      } catch (error) {
        failure = error;
        pollAt = Math.min(pollAt, Date.now() + retryDelay);
      }
    }
    failure = await refresh(started, failure);
    save();
    if (unsent.size) {
      const since = spinCutoff();
      const reports = [...unsent.values()].filter(
        (report) => report.eventAt >= since,
      );
      if (reports.length) await publishReports(db, reports);
      unsent.clear();
      save();
    }
    if (claimed) {
      await db.runTransaction(async (tx) => {
        const expired = await tx.get(
          events.where("eventAt", "<", spinCutoff()).limit(100).select(),
        );
        for (const doc of expired.docs) tx.delete(doc.ref);
      });
    }
    if (failure) throw failure;
  }

  // Publish progress during a slow refresh instead of waiting for every region.
  async function refresh(started: number, failure: unknown) {
    // Let background reads progress during a publication outage.
    const retryingPublish = unsent.size > 0;
    let liveChanged = false;
    for (let read = nextRead(started); read; read = nextRead(started)) {
      const { id, attempts } = read;
      // Publish ready notices together. On error, keep reading before backoff
      // so repeated failures can't starve retries and hourly reads.
      if (liveChanged && attempts && !failure && !retryingPublish) break;
      const brief = attempts < briefRetries;
      const observedAt = Date.now();
      // Only requests started after the latest reconnect cover its catch-up poll.
      const recent = readSinceReconnect;
      let report;
      let retry;
      try {
        report = await fetchReport(id, abort.signal);
        retry = !report && brief;
      } catch (error) {
        abort.signal.throwIfAborted();
        failure = error ?? failure;
        retry = attempts < maxRetries;
      }
      // A newer notice arrived during the request. Read the report again.
      if (pending.get(id) !== read) continue;
      if (report) {
        recent?.add(id);
        const published = catalog.reports.find(({ event }) => event.id === id);
        if (!isDeepStrictEqual(published?.event, report)) {
          unsent.set(id, { ...report, observedAt });
          if (!attempts) liveChanged = true;
        } else unsent.delete(id);
      }
      const due = Date.now() + (brief ? 5000 : retryDelay);
      if (retry) pending.set(id, { id, due, attempts: attempts + 1 });
      else pending.delete(id);
      if (Date.now() - started >= 30_000) break;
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

  return { catalog, start };
}
