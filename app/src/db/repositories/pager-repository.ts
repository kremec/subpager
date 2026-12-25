import { getTableColumns, inArray, sql } from "drizzle-orm";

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

const { id: _, ...eventColumns } = getTableColumns(eventsTable);
const eventUpdate = Object.fromEntries(
  Object.entries(eventColumns).map(([key, column]) => [
    key,
    sql`excluded.${sql.identifier(column.name)}`,
  ]),
);

function* batches<T>(rows: T[], size = 32) {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

export function cacheEvents(changes: EventChanges) {
  db.transaction((transaction) => {
    for (const ids of batches(changes.removedIds, 999))
      transaction.delete(eventsTable).where(inArray(eventsTable.id, ids)).run();
    for (const batch of batches(changes.events)) {
      transaction
        .insert(eventsTable)
        .values(batch)
        .onConflictDoUpdate({ target: eventsTable.id, set: eventUpdate })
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
