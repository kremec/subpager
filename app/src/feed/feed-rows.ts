import { inArray } from "drizzle-orm";

import { db } from "@/db/client";
import {
  changedEventIdsSince,
  getHistoryVersion,
  syncCursor,
} from "@/db/repositories/pager-repository";
import { eventsTable } from "@/db/schema";
import { useConnectionStore } from "@/stores/connection-store";
import { t } from "@/translation/use-translation";
import { eventSchema, type Event } from "@/types/events";
import type { Preferences } from "@/types/settings";
import { showsContent } from "@shared/event-filters";

interface FeedSnapshot {
  uid: string;
  version: number;
  events: Event[];
  loading: boolean;
  error?: string;
}

function readEvents(previous?: FeedSnapshot) {
  const ids =
    previous && !previous.loading && previous.error === undefined
      ? changedEventIdsSince(previous.version)
      : undefined;
  const rows = db
    .select()
    .from(eventsTable)
    .where(ids && inArray(eventsTable.id, ids))
    .all();
  const events = eventSchema.array().parse(rows);
  if (!previous || !ids) return events;
  if (!ids.length) return previous.events;

  // Keep edits in place and append inserts in write order, even for sort ties.
  const merged = new Map(previous.events.map((event) => [event.id, event]));
  const updated = new Map(events.map((event) => [event.id, event]));
  for (const id of ids) {
    const event = updated.get(id);
    if (event) merged.set(id, event);
    else merged.delete(id);
  }
  return [...merged.values()];
}

export function readFeed(previous?: FeedSnapshot): FeedSnapshot | undefined {
  const { uid, hasAccess } = useConnectionStore.getState();
  if (!uid || !hasAccess(uid)) return;
  const version = getHistoryVersion();
  try {
    const events = readEvents(previous?.uid === uid ? previous : undefined);
    return {
      uid,
      version,
      events,
      loading: events.length === 0 && !syncCursor(),
    };
  } catch {
    return {
      uid,
      version,
      events: [],
      loading: false,
      error: t("historyReadFailed"),
    };
  }
}

export function visibleFeedItems(events: Event[], preferences: Preferences) {
  const { disabledRegions } = preferences;
  const filtered: Event[] = [];
  for (const event of events) {
    if (!showsContent(event.content, preferences)) continue;
    const receptions = disabledRegions.length
      ? event.receptions.filter((row) => !disabledRegions.includes(row.region))
      : event.receptions;
    if (!receptions.length) continue;
    filtered.push(
      receptions.length === event.receptions.length
        ? event
        : { ...event, receptions },
    );
  }
  return filtered.sort(
    (a, b) =>
      b.receptions.at(-1)!.time.localeCompare(a.receptions.at(-1)!.time) ||
      b.id.localeCompare(a.id),
  );
}
