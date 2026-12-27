import {
  PushKind,
  type PushNotification,
} from "@/types/notifications/push-notification";
import type { PushSession } from "@/types/notifications/push-session";
import {
  NotificationBatch,
  type EventTarget,
} from "@/types/pager/event-target";
import type { PagerReception } from "@shared/events";
import { regionOf } from "@shared/event-filters";

const notificationBatchMs = 3 * 60_000;
export const notificationTtlMs = 5 * 60_000;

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

function sessionRows(target: EventTarget, start: number) {
  const { receptions, reception } = target;
  const end = start + notificationBatchMs;
  // Ingest already sorted the rows. Keep the first call for each unit.
  const units = new Map<number, PagerReception>();
  for (const row of receptions) {
    const at = Date.parse(row.time);
    if (at < start || at > end) continue;
    if (!units.has(row.ric)) units.set(row.ric, row);
    else if (row.ric === reception.ric) return;
  }
  return [...units.values()];
}

export function pagerNotification(
  target: EventTarget,
  sourceId: string,
  now: number,
  previous?: PushSession,
) {
  const { batch, receptions, reception, receivedTime: time } = target;
  if (!previous && batch !== NotificationBatch.NEW) return;
  const fresh = !previous || time > previous.start + notificationBatchMs;
  const start = fresh ? time : Math.min(time, previous.start);
  const expiresAt = start + notificationTtlMs;
  if (expiresAt <= now) return;

  // A late unit must not pull the latest unit outside the three-minute window.
  if (
    previous &&
    time < previous.start &&
    (batch !== NotificationBatch.EARLIER ||
      Date.parse(receptions.at(-1)!.time) > start + notificationBatchMs)
  )
    return;
  const rows = fresh ? [reception] : sessionRows(target, start);
  if (!rows) return;
  return {
    kind: PushKind.PAGER,
    eventId: target.event.id,
    region: regionOf(reception),
    body: target.content,
    session: {
      id: fresh ? sourceId : previous.id,
      start,
      title: rows.map(notificationTitle).join("\n"),
      rowRegions: rows.map(regionOf),
      revision: rows.length,
    },
    expiresAt,
  } satisfies PushNotification;
}
