import { sql } from "drizzle-orm";

import { db } from "@/db/client";
import { eventsTable, syncStateTable } from "@/db/schema";
import type { EventChanges, StoredEvent } from "@/types/events";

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
  const { seconds, nanoseconds } = changes.cursor;
  const cursor = { seconds, nanoseconds };

  db.transaction((transaction) => {
    if (removedIds.length) transaction.run(deleteEvents(removedIds));
    if (events.length) transaction.run(replaceEvents(events));

    transaction
      .insert(syncStateTable)
      .values({ slot: 1, ...cursor })
      .onConflictDoUpdate({ target: syncStateTable.slot, set: cursor })
      .run();
  });
}

// Bind each list once so even a full history fits in one statement.
function deleteEvents(ids: string[]) {
  return sql`
    DELETE FROM ${eventsTable}
    WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
  `;
}

function replaceEvents(events: StoredEvent[]) {
  return sql`
    INSERT OR REPLACE INTO ${eventsTable} (id, receptions, content, location, spinEvent)
    SELECT
      value ->> 'id',
      value ->> 'receptions',
      value ->> 'content',
      value ->> 'location',
      value ->> 'spinEvent'
    FROM json_each(${JSON.stringify(events)})
  `;
}
