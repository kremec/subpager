import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Firestore } from "firebase-admin/firestore";

import { watchQuery } from "@/firestore/watch-query";
import { spinCutoff } from "@/pager/event-job";
import { schedule } from "@/schedule";
import { fetchFeed, fetchReport } from "@/spin/client";
import { publishReports } from "@/spin/publish";
import {
  spinReport,
  type ObservedReport,
  type CatalogEntry,
} from "@/types/spin/catalog";

const pollInterval = 60_000;
const refreshInterval = 3_600_000;
const retryDelay = 300_000;
// Retry failed detail requests for about a day.
const maxRetries = 300;

interface PendingRead {
  due: number;
  attempts: number;
}

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function createSpinSync(db: Firestore) {
  const catalog = { reports: new Map<string, CatalogEntry>(), revision: "" };
  const unsent = new Map<string, ObservedReport>();
  const pending = new Map<string, PendingRead>();
  const abort = new AbortController();
  // Give the initial snapshot a chance to identify known feed IDs. Still
  // capture new IDs locally when Firestore is unavailable.
  let pollAt = Date.now() + 5000;
  let refreshAt = Infinity;
  let feed: Map<string, string> | undefined;
  const events = db.collection("spinEvents");

  function next() {
    // Retry a failed publication.
    if (unsent.size) return { at: 0 };
    const due = [...pending.values()].map((read) => read.due);
    return { at: Math.min(pollAt, refreshAt, ...due) };
  }

  function start(onChange?: () => void) {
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
        catalog.reports = new Map(
          reports.map((event) => [event.id, { event, hash: hash(event) }]),
        );
        catalog.revision = hash(reports);
        timer.wake();
        onChange?.();
      },
    );
    timer.wake();

    return () => {
      unsubscribe();
      abort.abort();
      return timer.stop();
    };
  }

  // Share the expensive detail sweep, not RSS discovery.
  // No permanent owner: any receiver can claim the next hour.
  async function claimRefresh() {
    const ref = db.collection("spinSync").doc("catalog");
    return db.runTransaction(async (tx) => {
      const current = await tx.get(ref);
      const now = Date.now();
      const next = current.get("nextRefresh");
      if (next > now) return { at: next, claimed: false };
      const at = now + refreshInterval;
      tx.set(ref, { nextRefresh: at });
      return { at, claimed: true };
    });
  }

  async function run() {
    const started = Date.now();
    let failure: unknown;
    if (pollAt <= started) {
      pollAt = started + pollInterval;
      try {
        const items = await fetchFeed(abort.signal);
        // On startup the shared catalog already covers known IDs. Subsequent
        // changes include the first written report for a provisional incident.
        for (const [id, item] of items) {
          const changed = feed
            ? feed.get(id) !== item
            : !catalog.reports.has(id);
          if (changed) queue(id);
        }
        feed = items;
      } catch (error) {
        abort.signal.throwIfAborted();
        failure = error;
      }
    }
    let claimed = false;
    if (refreshAt <= started) {
      try {
        const result = await claimRefresh();
        refreshAt = result.at;
        claimed = result.claimed;
        if (claimed) {
          const since = spinCutoff();
          for (const { event } of catalog.reports.values())
            if (event.eventAt >= since) queue(event.id);
        }
      } catch (error) {
        failure = error;
        refreshAt = Date.now() + retryDelay;
      }
    }
    failure = await refresh(started, failure);
    if (unsent.size) {
      const since = spinCutoff();
      const reports = [...unsent.values()].filter(
        (report) => report.eventAt >= since,
      );
      if (reports.length) await publishReports(db, reports);
      unsent.clear();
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

  // Publish in batches so a slow sweep cannot hold up discovery indefinitely.
  async function refresh(started: number, failure: unknown) {
    for (const [id, read] of pending) {
      if (read.due > started) continue;
      const observedAt = Date.now();
      let retry = false;
      try {
        const report = await fetchReport(id, abort.signal);
        if (report) {
          const published = catalog.reports.get(id);
          if (!isDeepStrictEqual(published?.event, report))
            unsent.set(id, { ...report, observedAt });
          else unsent.delete(id);
        } else {
          // A new feed entry can precede its public details.
          retry = !!feed?.has(id);
        }
      } catch (error) {
        abort.signal.throwIfAborted();
        failure = error;
        retry = true;
      }
      if (retry && ++read.attempts < maxRetries)
        read.due = Date.now() + retryDelay;
      else pending.delete(id);
      if (Date.now() - started >= 30_000) break;
    }
    return failure;
  }

  function queue(id: string) {
    if (!pending.has(id)) pending.set(id, { due: 0, attempts: 0 });
  }

  return { catalog, start };
}
