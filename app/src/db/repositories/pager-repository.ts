import { inArray } from "drizzle-orm";

import { db } from "@/db/client";
import { eventsTable, syncStateTable } from "@/db/schema";
import type { EventChanges } from "@/types/events";

// Publish only committed writes. Each listener can read the same latest batch.
const maxIncrementalIds = 100;
let historyVersion = 0;
let changedIds: string[] | undefined;

export function getHistoryVersion() {
  return historyVersion;
}

export function changedEventIdsSince(version: number) {
  if (version === historyVersion - 1) return changedIds;
}

export function clearHistory() {
  db.transaction((transaction) => {
    transaction.delete(eventsTable).run();
    transaction.delete(syncStateTable).run();
  });
  historyVersion++;
  changedIds = undefined;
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
  changedIds = undefined;
  const { events, removedIds } = changes;
  if (events.length + removedIds.length > maxIncrementalIds) return;
  const ids = [...events.map((event) => event.id), ...removedIds];
  // A delete and reinsert of the same ID can change its row position.
  if (new Set(ids).size === ids.length) changedIds = ids;
}
