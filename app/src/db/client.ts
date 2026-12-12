import { deleteDatabaseSync, openDatabaseSync } from "expo-sqlite";

import { drizzle } from "drizzle-orm/expo-sqlite";

const databaseName = "subpager-history.db";

function openDatabase() {
  const expoDb = openDatabaseSync(databaseName, { enableChangeListener: true });
  expoDb.execSync("PRAGMA secure_delete = ON");
  return drizzle(expoDb);
}

export let db = openDatabase();

// If revocation cannot clear the tables, discard the entire offline cache.
export function resetDatabase() {
  db.$client.closeSync();
  deleteDatabaseSync(databaseName);
  db = openDatabase();
}
