import { desc, eq, inArray, sql } from "drizzle-orm";

import { deleteCache, getDatabase, initializeDatabase } from "@/db/client";
import {
  approvalTable,
  messagesTable,
  spinEventsTable,
  syncStateTable,
} from "@/db/schema";
import type {
  CachedSync,
  MessageChanges,
  MessagePreferences,
  PagerMessage,
  SpinEvent,
} from "@/pager/types";

export function cachedApproval(uid: string) {
  return !!getDatabase()
    .select({ uid: approvalTable.uid })
    .from(approvalTable)
    .where(eq(approvalTable.uid, uid))
    .get();
}

export function cachedMessagePreferences(uid: string): MessagePreferences {
  const saved = getDatabase()
    .select()
    .from(approvalTable)
    .where(eq(approvalTable.uid, uid))
    .get();
  return {
    showTestMessages: saved?.showTestMessages ?? true,
    showVajaMessages: saved?.showVajaMessages ?? true,
    disabledRegions: saved?.disabledRegions ?? [],
  };
}

export function cacheMessagePreferences(
  uid: string,
  preferences: MessagePreferences,
) {
  getDatabase()
    .update(approvalTable)
    .set(preferences)
    .where(eq(approvalTable.uid, uid))
    .run();
}

export function cacheApproval(uid: string, approved: boolean) {
  if (approved === cachedApproval(uid)) return;
  try {
    getDatabase().transaction((tx) => {
      tx.delete(messagesTable).run();
      tx.delete(spinEventsTable).run();
      tx.delete(syncStateTable).run();
      tx.delete(approvalTable).run();
      if (approved) tx.insert(approvalTable).values({ uid }).run();
    });
  } catch (error) {
    if (approved) throw error;
    deleteCache();
    return initializeDatabase();
  }
}

export function cachedSpinEvents(uid: string): SpinEvent[] {
  if (!cachedApproval(uid)) return [];
  const db = getDatabase();
  return db
    .select()
    .from(spinEventsTable)
    .where(
      inArray(
        spinEventsTable.id,
        db.select({ id: messagesTable.spinEventId }).from(messagesTable),
      ),
    )
    .all();
}

export function cacheSpinEvent(
  uid: string,
  id: string,
  event: SpinEvent | null,
) {
  if (!cachedApproval(uid)) return false;
  const db = getDatabase();
  if (!event) {
    db.delete(spinEventsTable).where(eq(spinEventsTable.id, id)).run();
    return true;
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
  return true;
}

export function cachedMessages(uid: string): PagerMessage[] | null {
  if (!cachedApproval(uid)) return null;
  return getDatabase()
    .select()
    .from(messagesTable)
    .orderBy(
      desc(sql`json_extract(${messagesTable.receptions}, '$[#-1].time')`),
      desc(messagesTable.id),
    )
    .all();
}

export function cachedSync(uid: string): CachedSync {
  const saved = cachedApproval(uid)
    ? getDatabase()
        .select()
        .from(syncStateTable)
        .where(eq(syncStateTable.slot, 1))
        .get()
    : null;
  return {
    initialized: saved?.initialized ?? false,
    cursor: {
      seconds: saved?.seconds ?? 0,
      nanoseconds: saved?.nanoseconds ?? 0,
    },
  };
}

export function cacheMessages(
  uid: string,
  messages: PagerMessage[],
  changes?: MessageChanges,
) {
  if (!cachedApproval(uid)) return false;
  getDatabase().transaction((tx) => {
    if (!changes || changes.reset) tx.delete(messagesTable).run();
    for (const id of changes?.removedIds ?? []) {
      tx.delete(messagesTable).where(eq(messagesTable.id, id)).run();
    }
    for (const message of messages) {
      const row = {
        ...message,
        location: message.location ?? null,
        spinEventId: message.spinEventId ?? null,
        spinMatchStatus: message.spinMatchStatus ?? null,
      };
      const insert = tx.insert(messagesTable).values(row);
      if (changes)
        insert.onConflictDoUpdate({ target: messagesTable.id, set: row }).run();
      else insert.run();
    }
    if (changes) {
      const state = { initialized: true, ...changes.cursor };
      tx.insert(syncStateTable)
        .values({ slot: 1, ...state })
        .onConflictDoUpdate({ target: syncStateTable.slot, set: state })
        .run();
    }
  });
  return true;
}
