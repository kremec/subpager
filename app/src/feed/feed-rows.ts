import { db } from "@/db/client";
import { syncCursor } from "@/db/repositories/pager-repository";
import { eventsTable } from "@/db/schema";
import { useConnectionStore } from "@/stores/connection-store";
import { t } from "@/translation/use-translation";
import { eventSchema, type Event } from "@/types/events";
import type { Preferences } from "@/types/settings";
import { showsContent } from "@shared/event-filters";

export function readFeed() {
  const { uid, hasAccess } = useConnectionStore.getState();
  if (!uid || !hasAccess(uid)) return;
  try {
    const events = eventSchema
      .array()
      .parse(db.select().from(eventsTable).all());
    return { uid, events, loading: events.length === 0 && !syncCursor() };
  } catch {
    return { uid, events: [], loading: false, error: t("historyReadFailed") };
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
