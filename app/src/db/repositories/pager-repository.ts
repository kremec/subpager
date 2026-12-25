import { eq } from "drizzle-orm";
import type { QueryDocumentSnapshot, Timestamp } from "firebase/firestore";

import { db } from "@/db/client";
import { eventsTable, syncStateTable } from "@/db/schema";
import type { StoredEvent } from "@/types/events";

export function clearHistory() {
  db.transaction((transaction) => {
    transaction.delete(eventsTable).run();
    transaction.delete(syncStateTable).run();
  });
}

export function syncCursor() {
  return db.select().from(syncStateTable).get();
}

export function cacheEvents(
  documents: readonly QueryDocumentSnapshot[],
  cursor: Timestamp,
) {
  return db.transaction((transaction) => {
    for (const item of documents) {
      const data = item.data();
      if (data.updatedAt > cursor) cursor = data.updatedAt;
      // The server retains deletion markers so offline devices can catch up.
      if (data.deleted) {
        transaction
          .delete(eventsTable)
          .where(eq(eventsTable.id, item.id))
          .run();
        continue;
      }

      const event: StoredEvent = {
        id: item.id,
        receptions: data.receptions,
        content: data.content,
        location: data.location ?? null,
        spinEvent: data.spinEvent ?? null,
      };
      transaction
        .insert(eventsTable)
        .values(event)
        .onConflictDoUpdate({ target: eventsTable.id, set: event })
        .run();
    }

    const { seconds, nanoseconds } = cursor;
    transaction
      .insert(syncStateTable)
      .values({ slot: 1, seconds, nanoseconds })
      .onConflictDoUpdate({
        target: syncStateTable.slot,
        set: { seconds, nanoseconds },
      })
      .run();
    return cursor;
  });
}
