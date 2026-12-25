import { sql } from "drizzle-orm";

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
    // Bind each list once so full history syncs cannot exceed SQLite's parameter limit.
    if (removedIds.length)
      transaction.run(sql`
        DELETE FROM ${eventsTable}
        WHERE id IN (SELECT value FROM json_each(${JSON.stringify(removedIds)}))
      `);
    if (events.length)
      transaction.run(sql`
        INSERT OR REPLACE INTO ${eventsTable} (id, receptions, content, location, spinEvent)
        SELECT value ->> 'id', value ->> 'receptions', value ->> 'content',
               value ->> 'location', value ->> 'spinEvent'
        FROM json_each(${JSON.stringify(events)})
      `);

    const { seconds, nanoseconds } = changes.cursor;
    const cursor = { seconds, nanoseconds };
    transaction
      .insert(syncStateTable)
      .values({ slot: 1, ...cursor })
      .onConflictDoUpdate({ target: syncStateTable.slot, set: cursor })
      .run();
  });
}
