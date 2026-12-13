import type { PagerReception } from "../../../shared/pager-event";
import { regionOf, type Region } from "../../../shared/message-filters";

export interface PushSession {
  id: string;
  start: number;
  title: string;
  rowRegions: Region[];
  revision: number;
}

const notificationBatchMs = 180_000;
export const notificationTtlMs = 300_000;
export const notificationReplacementDelayMs = 2_000;

// Classify against the fixed three-minute windows in reception order.
export function notificationBatch(
  receptions: PagerReception[],
  receivedAt: number,
) {
  let start = -Infinity;
  for (const reception of receptions) {
    const at = Date.parse(reception.time);
    if (at > receivedAt) {
      if (receivedAt - start <= notificationBatchMs) return "existing";
      return "earlier";
    }
    if (at - start > notificationBatchMs) start = at;
  }
  return receivedAt - start <= notificationBatchMs ? "existing" : "new";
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

// A late upload must not reopen an earlier session or page the same unit twice.
export function nextPushSession(
  previous: PushSession | undefined,
  batch: ReturnType<typeof notificationBatch>,
  messageId: string,
  receptions: PagerReception[],
  reception: PagerReception,
): PushSession | undefined {
  const time = Date.parse(reception.time);
  if (!previous || time - previous.start > notificationBatchMs) {
    if (!previous && batch !== "new") return;
    return {
      id: messageId,
      start: time,
      title: notificationTitle(reception),
      rowRegions: [regionOf(reception)],
      revision: 1,
    };
  }
  // Another receiver may upload the earlier unit last. Only extend this
  // session backwards if every current row still fits the same window.
  const start = Math.min(time, previous.start);
  if (
    time < previous.start &&
    (batch !== "earlier" ||
      Date.parse(receptions.at(-1)!.time) > start + notificationBatchMs)
  )
    return;

  const units = new Map<number, PagerReception>();
  for (const item of receptions) {
    const elapsed = Date.parse(item.time) - start;
    if (elapsed < 0 || elapsed > notificationBatchMs) continue;
    if (item.ric === reception.ric) return;
    if (!units.has(item.ric)) units.set(item.ric, item);
  }
  const rows = [...units.values(), reception].sort((a, b) =>
    a.time.localeCompare(b.time),
  );
  return {
    id: previous.id,
    start,
    title: rows.map(notificationTitle).join("\n"),
    rowRegions: rows.map(regionOf),
    revision: rows.length,
  };
}
