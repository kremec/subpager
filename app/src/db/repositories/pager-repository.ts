import { inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { db } from "@/db/client";
import { eventsTable, syncStateTable } from "@/db/schema";
import type { EventChanges } from "@/types/events";

export function clearHistory() {
  db.transaction((transaction) => {
    transaction.delete(eventsTable).run();
    transaction.delete(syncStateTable).run();
  });
}

export function syncCursor() {
  return db.select().from(syncStateTable).get();
}

export function cacheEvents(changes: EventChanges) {
  const { events, removedIds } = changes;
  db.transaction((transaction) => {
    // Keep full syncs below SQLite's parameter limit (five values per event).
    const batchSize = 100;
    for (let i = 0; i < removedIds.length; i += batchSize)
      transaction
        .delete(eventsTable)
        .where(inArray(eventsTable.id, removedIds.slice(i, i + batchSize)))
        .run();

    for (let i = 0; i < events.length; i += batchSize)
      transaction
        .insert(eventsTable)
        .values(events.slice(i, i + batchSize))
        .onConflictDoUpdate({
          target: eventsTable.id,
          set: alias(eventsTable, "excluded"),
        })
        .run();

    const { seconds, nanoseconds } = changes.cursor;
    const cursor = { seconds, nanoseconds };
    transaction
      .insert(syncStateTable)
      .values({ slot: 1, ...cursor })
      .onConflictDoUpdate({ target: syncStateTable.slot, set: cursor })
      .run();
  });
}
