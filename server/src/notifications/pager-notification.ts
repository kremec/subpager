import {
  PushKind,
  type PushNotification,
  type PushSession,
} from "@/types/notifications/push-notification";
import type { PagerReception } from "@shared/events";
import { regionOf } from "@shared/event-filters";

const sessionWindowMs = 3 * 60_000;
const notificationTtlMs = 5 * 60_000;

export function sessionDeadline(start: number) {
  return start + sessionWindowMs;
}

export function notificationDeadline(start: number) {
  return start + notificationTtlMs;
}

export enum SessionPosition {
  NEW = "new",
  EARLIER = "earlier",
  EXISTING = "existing",
}

// Each paging session starts at its first reception. Later calls never extend it.
export function sessionPosition(
  receptions: PagerReception[],
  receivedAt: number,
) {
  let start = -Infinity;
  let latest = -Infinity;
  for (const { time } of receptions) {
    const at = Date.parse(time);
    if (at > receivedAt)
      return { position: SessionPosition.EARLIER, closed: false };
    latest = Math.max(latest, at);
    if (at <= sessionDeadline(start)) continue;
    start = at;
    if (receivedAt <= sessionDeadline(start))
      return { position: SessionPosition.EXISTING, closed: false };
  }
  // A stored push session can start later than this grouping, but never
  // later than the latest reception. Invalid times keep the read.
  return {
    position: SessionPosition.NEW,
    closed: receivedAt > sessionDeadline(latest),
  };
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

interface StoredReception {
  eventId: string;
  sourceId: string;
  content: string;
  reception: PagerReception;
  receptions: PagerReception[]; // All of the event's receptions, by time.
  position: SessionPosition;
  previous?: Pick<PushSession, "start" | "id">;
}

export function pagerNotification(stored: StoredReception) {
  const { reception, receptions, position, previous } = stored;
  if (!previous && position !== SessionPosition.NEW) return;

  const receivedAt = Date.parse(reception.time);
  const current =
    previous && receivedAt <= sessionDeadline(previous.start)
      ? previous
      : undefined;
  const start = Math.min(receivedAt, current?.start ?? receivedAt);
  const end = sessionDeadline(start);
  const expiresAt = notificationDeadline(start);
  if (expiresAt <= Date.now()) return;

  // A late unit can move the start back only if the latest call still fits.
  const earlier = current && start < current.start;
  if (earlier) {
    if (position !== SessionPosition.EARLIER) return;
    if (Date.parse(receptions.at(-1)!.time) > end) return;
  }
  const timing = earlier
    ? { start, correctedStarts: { [current.id]: start } }
    : { start };

  // Keep the first call of each unit. A repeated call does not alert again.
  const firstCalls = new Map<number, PagerReception>();
  for (const call of receptions) {
    const at = Date.parse(call.time);
    if (at < start || at > end) continue;
    if (!firstCalls.has(call.ric)) firstCalls.set(call.ric, call);
    else if (call.ric === reception.ric) {
      // A repeated unit can still shorten the session without another alert.
      return earlier ? timing : undefined;
    }
  }
  const rows = [...firstCalls.values()];
  return {
    kind: PushKind.PAGER,
    eventId: stored.eventId,
    region: regionOf(reception),
    body: stored.content,
    session: {
      id: current?.id ?? stored.sourceId,
      ...timing,
      title: rows.map(notificationTitle).join("\n"),
      rowRegions: rows.map(regionOf),
      revision: rows.length,
    },
    expiresAt,
  } satisfies PushNotification;
}
