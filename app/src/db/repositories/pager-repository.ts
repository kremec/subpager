import { inArray, sql } from "drizzle-orm";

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

function* batches<T>(rows: T[]) {
  const size = 32;
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

export function cacheEvents(changes: EventChanges) {
  db.transaction((transaction) => {
    if (changes.removedIds.length)
      transaction
        .delete(eventsTable)
        .where(inArray(eventsTable.id, changes.removedIds))
        .run();
    for (const batch of batches(changes.events)) {
      transaction
        .insert(eventsTable)
        .values(batch)
        .onConflictDoUpdate({
          target: eventsTable.id,
          set: {
            receptions: sql`excluded.receptions`,
            content: sql`excluded.content`,
            location: sql`excluded.location`,
            spinEvent: sql`excluded.spinEvent`,
          },
        })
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
}
