import { openDatabaseSync } from "expo-sqlite";

import { drizzle } from "drizzle-orm/expo-sqlite";

export const expoDb = openDatabaseSync("subpager-history.db", {
  enableChangeListener: true,
});
expoDb.execSync("PRAGMA secure_delete = ON");

export const db = drizzle(expoDb);
