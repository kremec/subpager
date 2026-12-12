import { deleteDatabaseSync, openDatabaseSync } from "expo-sqlite";

import { drizzle } from "drizzle-orm/expo-sqlite";

import { migrateDatabase } from "@/db/database-migration";

const databaseName = "subpager-cache.db";
let database: ReturnType<typeof drizzle> | undefined;

// Do not expose a partially migrated approval or history to the live listeners.
export async function initializeDatabase() {
  if (database) return;
  const opened = openDatabaseSync(databaseName, { enableChangeListener: true });
  try {
    const db = drizzle(opened);
    await migrateDatabase(db);
    database = db;
  } catch (error) {
    opened.closeSync();
    throw error;
  }
}

export function getDatabase() {
  if (!database) throw new Error("Cache unavailable");
  return database;
}

export function deleteCache() {
  database?.$client.closeSync();
  database = undefined;
  deleteDatabaseSync(databaseName);
}
