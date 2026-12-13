import { eq, inArray } from "drizzle-orm";

import { db, resetDatabase } from "@/db/client";
import { migrateDatabase } from "@/db/database-migration";
import {
  approvalTable,
  messagesTable,
  spinEventsTable,
  syncStateTable,
} from "@/db/schema";
import type {
  MessageChanges,
  MessagePreferences,
  SpinEvent,
} from "@/pager/types";

export function cachedApproval(uid: string): MessagePreferences | undefined {
  return db
    .select({
      showTestMessages: approvalTable.showTestMessages,
      showVajaMessages: approvalTable.showVajaMessages,
      disabledRegions: approvalTable.disabledRegions,
    })
    .from(approvalTable)
    .where(eq(approvalTable.uid, uid))
    .get();
}

export function cacheApproval(
  uid: string,
  preferences: MessagePreferences | null,
) {
  try {
    const owner = db
      .select({ uid: approvalTable.uid })
      .from(approvalTable)
      .get();
    if (preferences && owner?.uid === uid) {
      db.update(approvalTable)
        .set(preferences)
        .where(eq(approvalTable.uid, uid))
        .run();
      return;
    }
    if (!preferences && owner?.uid !== uid) return;
    db.transaction((transaction) => {
      transaction.delete(messagesTable).run();
      transaction.delete(spinEventsTable).run();
      transaction.delete(syncStateTable).run();
      transaction.delete(approvalTable).run();
      if (preferences)
        transaction
          .insert(approvalTable)
          .values({ uid, ...preferences })
          .run();
    });
  } catch (error) {
    if (preferences) throw error;
    resetDatabase();
    return migrateDatabase();
  }
}

export function cachedHistory(uid: string) {
  if (!cachedApproval(uid)) return;
  const messages = db.select().from(messagesTable).all();
  const spinEvents = db
    .select()
    .from(spinEventsTable)
    .where(
      inArray(
        spinEventsTable.id,
        db.select({ id: messagesTable.spinEventId }).from(messagesTable),
      ),
    )
    .all();
  const cursor = db
    .select({
      seconds: syncStateTable.seconds,
      nanoseconds: syncStateTable.nanoseconds,
    })
    .from(syncStateTable)
    .get();
  return { messages, spinEvents, cursor };
}

export function cacheSpinEvent(
  uid: string,
  id: string,
  event: SpinEvent | null,
) {
  if (!cachedApproval(uid)) return;
  if (!event) {
    db.delete(spinEventsTable).where(eq(spinEventsTable.id, id)).run();
    return;
  }
  const row = {
    ...event,
    id,
    municipality: event.municipality ?? null,
    category: event.category ?? null,
    reportedAtLocal: event.reportedAtLocal ?? null,
    latitude: event.latitude ?? null,
    longitude: event.longitude ?? null,
  };
  db.insert(spinEventsTable)
    .values(row)
    .onConflictDoUpdate({ target: spinEventsTable.id, set: row })
    .run();
}

export function cacheMessages(uid: string, changes: MessageChanges) {
  if (!cachedApproval(uid)) return false;
  db.transaction((transaction) => {
    if (changes.reset) transaction.delete(messagesTable).run();
    for (const id of changes.removedIds) {
      transaction.delete(messagesTable).where(eq(messagesTable.id, id)).run();
    }
    for (const message of changes.messages) {
      const row = {
        ...message,
        location: message.location ?? null,
        spinEventId: message.spinEventId ?? null,
        spinMatchStatus: message.spinMatchStatus ?? null,
      };
      transaction
        .insert(messagesTable)
        .values(row)
        .onConflictDoUpdate({ target: messagesTable.id, set: row })
        .run();
    }
    transaction
      .insert(syncStateTable)
      .values({ slot: 1, ...changes.cursor })
      .onConflictDoUpdate({ target: syncStateTable.slot, set: changes.cursor })
      .run();
  });
  return true;
}
