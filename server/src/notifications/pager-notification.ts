import type { DocumentReference, Transaction } from "firebase-admin/firestore";
import type { FirestoreUsers } from "@/firestore/users";
import { queuePushJobs } from "@/notifications/queue";
import type { PushSession } from "@/types/notifications/push-session";
import {
  NotificationBatch,
  type PagerAlert,
} from "@/types/notifications/pager-alert";
import type { PagerReception } from "@shared/events";
import { regionOf } from "@shared/event-filters";

const notificationBatchMs = 180_000;
export const notificationTtlMs = 300_000;
const notificationReplacementDelayMs = 2_000;

// Classify against the fixed three-minute windows in reception order.
export function notificationBatch(
  receptions: PagerReception[],
  receivedAt: number,
): NotificationBatch {
  let start = -Infinity;
  for (const { time } of receptions) {
    const at = Date.parse(time);
    if (at > receivedAt) return NotificationBatch.EARLIER;
    if (at - start <= notificationBatchMs) continue;
    start = at;
    if (receivedAt - start <= notificationBatchMs)
      return NotificationBatch.EXISTING;
  }
  return NotificationBatch.NEW;
}

const receivedAtFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Ljubljana",
  dateStyle: "short",
  timeStyle: "short",
  hour12: false,
});

function notificationTitle(reception: PagerReception) {
  const unit =
    reception.unitName?.replace(/\s+/g, " ") || String(reception.ric);
  return `${unit} · ${receivedAtFormatter.format(new Date(reception.time))}`;
}

function buildSession(
  id: string,
  start: number,
  rows: PagerReception[],
): PushSession {
  return {
    id,
    start,
    title: rows.map(notificationTitle).join("\n"),
    rowRegions: rows.map(regionOf),
    revision: rows.length,
  };
}

function nextPushSession(alert: PagerAlert) {
  const { previous, batch, sourceId, receptions, reception } = alert;
  const time = Date.parse(reception.time);
  if (!previous && batch !== NotificationBatch.NEW) return;
  if (!previous || time > previous.start + notificationBatchMs)
    return buildSession(sourceId, time, [reception]);

  // A late unit must not pull the latest unit outside the three-minute window.
  const start = Math.min(time, previous.start);
  const end = start + notificationBatchMs;
  if (
    time < previous.start &&
    (batch !== NotificationBatch.EARLIER ||
      Date.parse(receptions.at(-1)!.time) > end)
  )
    return;

  // Ingest already sorted the rows. Keep the first call for each unit.
  const units = new Map<number, PagerReception>();
  for (const row of receptions) {
    const at = Date.parse(row.time);
    if (at < start || at > end) continue;
    if (!units.has(row.ric)) units.set(row.ric, row);
    else if (row.ric === reception.ric) return;
  }
  return buildSession(previous.id, start, [...units.values()]);
}

export function queuePagerAlert(
  tx: Transaction,
  users: FirestoreUsers,
  ref: DocumentReference,
  alert: PagerAlert,
) {
  const session = nextPushSession(alert);
  if (!session) return;
  const { reception, body, now } = alert;
  const expiresAt = session.start + notificationTtlMs;
  if (expiresAt <= now) return;
  // Give the first alert a head start when several units arrive together.
  const nextAttempt =
    now + (session.revision > 1 ? notificationReplacementDelayMs : 0);
  const region = regionOf(reception);
  // Keep the session even if only a later unit has subscribers.
  tx.set(ref, session);
  queuePushJobs(ref.firestore, tx, {
    eventId: ref.id,
    recipients: users.recipients({ body, region }, nextAttempt),
    title: session.title,
    region,
    rowRegions: session.rowRegions,
    body,
    pagerSessionId: session.id,
    pagerRevision: session.revision,
    expiresAt,
    nextAttempt,
  });
}
