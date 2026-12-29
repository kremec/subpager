import { inArray } from "drizzle-orm";

import { db } from "@/db/client";
import { eventsTable, syncStateTable } from "@/db/schema";
import type { EventChanges } from "@/types/events";

// Count committed writes even when no SQLite listener is attached yet.
let historyVersion = 0;

export function getHistoryVersion() {
  return historyVersion;
}

export function clearHistory() {
  db.transaction((transaction) => {
    transaction.delete(eventsTable).run();
    transaction.delete(syncStateTable).run();
  });
  historyVersion++;
}

export function syncCursor() {
  return db.select().from(syncStateTable).get();
}

export function cacheEvents(changes: EventChanges) {
  db.transaction((transaction) => {
    if (changes.removedIds.length)
      transaction
        .delete(eventsTable)
        .where(inArray(eventsTable.id, changes.removedIds))
        .run();
    for (const event of changes.events) {
      transaction
        .insert(eventsTable)
        .values(event)
        .onConflictDoUpdate({ target: eventsTable.id, set: event })
        .run();
    }
    const { seconds, nanoseconds } = changes.cursor;
    const cursor = { seconds, nanoseconds };
    transaction
      .insert(syncStateTable)
      .values({ slot: 1, ...cursor })
      .onConflictDoUpdate({ target: syncStateTable.slot, set: cursor })
      .run();
  });
  historyVersion++;
}
