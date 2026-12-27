import {
  PushKind,
  type PushNotification,
} from "@/types/notifications/push-notification";
import type { PushSession } from "@/types/notifications/push-session";
import { SessionPosition, type EventChange } from "@/types/pager/event-change";
import type { PagerReception } from "@shared/events";
import { regionOf } from "@shared/event-filters";

const sessionWindowMs = 3 * 60_000;
export const notificationTtlMs = 5 * 60_000;

// Each paging session starts at its first reception. Later calls never extend it.
export function sessionPosition(
  receptions: PagerReception[],
  receivedAt: number,
): SessionPosition {
  let start = -Infinity;
  for (const { time } of receptions) {
    const at = Date.parse(time);
    if (at > receivedAt) return SessionPosition.EARLIER;
    if (at - start <= sessionWindowMs) continue;
    start = at;
    if (receivedAt - start <= sessionWindowMs) return SessionPosition.EXISTING;
  }
  return SessionPosition.NEW;
}

function sessionRows(change: EventChange, start: number) {
  const end = start + sessionWindowMs;
  const firstByRic = new Map<number, PagerReception>();
  for (const row of change.receptions) {
    const time = Date.parse(row.time);
    if (time < start || time > end) continue;
    if (firstByRic.has(row.ric)) {
      // Suppress the alert only if the incoming RIC repeats in this session.
      if (row.ric === change.reception.ric) return;
      continue;
    }
    firstByRic.set(row.ric, row);
  }
  return [...firstByRic.values()];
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

export function pagerNotification(
  change: EventChange,
  sourceId: string,
  now: number,
  previous?: PushSession,
) {
  const { receptions, reception, receivedTime } = change;
  if (!previous && change.sessionPosition !== SessionPosition.NEW) return;

  const startsSession =
    !previous || receivedTime > previous.start + sessionWindowMs;
  const start = startsSession
    ? receivedTime
    : Math.min(receivedTime, previous.start);
  const expiresAt = start + notificationTtlMs;
  if (expiresAt <= now) return;

  // A late unit can move the start back only if the latest call still fits.
  if (previous && start < previous.start) {
    if (change.sessionPosition !== SessionPosition.EARLIER) return;
    if (Date.parse(receptions.at(-1)!.time) > start + sessionWindowMs) return;
  }

  const rows = startsSession ? [reception] : sessionRows(change, start);
  if (!rows) return;
  return {
    kind: PushKind.PAGER,
    eventId: change.eventId,
    region: regionOf(reception),
    body: change.content,
    session: {
      id: startsSession ? sourceId : previous.id,
      start,
      title: rows.map(notificationTitle).join("\n"),
      rowRegions: rows.map(regionOf),
      revision: rows.length,
    },
    expiresAt,
  } satisfies PushNotification;
}
