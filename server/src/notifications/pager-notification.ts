import {
  PushKind,
  type PushNotification,
  type SessionTiming,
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
  for (const { time } of receptions) {
    const at = Date.parse(time);
    if (at > receivedAt) return SessionPosition.EARLIER;
    if (at <= sessionDeadline(start)) continue;
    start = at;
    if (receivedAt <= sessionDeadline(start)) return SessionPosition.EXISTING;
  }
  return SessionPosition.NEW;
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
  previous?: SessionTiming;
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
  const timing = {
    id: current?.id ?? stored.sourceId,
    start,
    ...(earlier && { correctedStarts: { [current.id]: start } }),
  };
  const firstCalls = new Map<number, PagerReception>();
  for (const call of receptions) {
    const at = Date.parse(call.time);
    if (at < start || at > end) continue;
    // A repeat can shorten the session but must not change its queued rows.
    if (firstCalls.has(call.ric)) {
      if (call.ric === reception.ric) return earlier ? { timing } : undefined;
      continue;
    }
    firstCalls.set(call.ric, call);
  }

  const calls = [...firstCalls.values()];
  const alert = {
    kind: PushKind.PAGER,
    eventId: stored.eventId,
    region: regionOf(reception),
    body: stored.content,
    session: { ...timing, rows: calls.map(notificationRow) },
    expiresAt,
  } satisfies PushNotification;
  return { timing: { ...timing, calls: calls.map(callKey) }, alert };
}

function callKey(call: PagerReception) {
  return `${call.ric}:${Date.parse(call.time)}`;
}

function notificationRow(call: PagerReception) {
  return { title: notificationTitle(call), region: regionOf(call) };
}

// Late arrivals can reorder receptions. Keep the calls selected for this revision.
export function sessionRows(receptions: PagerReception[], calls: string[]) {
  const selected = new Set(calls);
  return receptions
    .filter((call) => selected.has(callKey(call)))
    .map(notificationRow);
}
