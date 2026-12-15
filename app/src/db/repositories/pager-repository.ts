import { inArray } from "drizzle-orm";

import { db } from "@/db/client";
import { eventsTable, syncStateTable } from "@/db/schema";
import type { MessageChanges } from "@/types/pager-message";

export function clearHistory() {
  db.transaction((transaction) => {
    transaction.delete(eventsTable).run();
    transaction.delete(syncStateTable).run();
  });
}

export function syncCursor() {
  return db.select().from(syncStateTable).get();
}

export function cacheMessages(changes: MessageChanges) {
  db.transaction((transaction) => {
    if (changes.reset) transaction.delete(eventsTable).run();
    else if (changes.removedIds.length)
      transaction
        .delete(eventsTable)
        .where(inArray(eventsTable.id, changes.removedIds))
        .run();
    for (const message of changes.messages) {
      transaction
        .insert(eventsTable)
        .values(message)
        .onConflictDoUpdate({ target: eventsTable.id, set: message })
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
