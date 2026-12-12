import type { drizzle } from "drizzle-orm/expo-sqlite";
import { migrate } from "drizzle-orm/expo-sqlite/migrator";

import migrations from "@drizzle/migrations";

export async function migrateDatabase(
  db: ReturnType<typeof drizzle>,
): Promise<void> {
  const opened = db.$client;
  opened.execSync("PRAGMA secure_delete = ON");
  await migrate(db, migrations);

  // The initial migration also adopts existing tables. Normalize pre-Drizzle
  // columns once, including installs that skipped earlier app releases.
  const version = opened.getFirstSync<{ user_version: number }>(
    "PRAGMA user_version",
  )!.user_version;
  if (version >= 7) return;
  opened.withTransactionSync(() => {
    opened.execSync("DROP TABLE IF EXISTS ric_units");
    const approval = opened
      .getAllSync<{ name: string }>("PRAGMA table_info(approval)")
      .map((column) => column.name);
    for (const column of ["showTestMessages", "showVajaMessages"]) {
      if (!approval.includes(column))
        opened.execSync(
          `ALTER TABLE approval ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 1`,
        );
    }
    if (!approval.includes("disabledRegions"))
      opened.execSync(
        "ALTER TABLE approval ADD COLUMN disabledRegions TEXT NOT NULL DEFAULT '[]'",
      );
    const columns = opened
      .getAllSync<{ name: string }>("PRAGMA table_info(messages)")
      .map((column) => column.name);
    for (const column of ["spinEventId", "spinMatchStatus"]) {
      if (!columns.includes(column))
        opened.execSync(`ALTER TABLE messages ADD COLUMN ${column} TEXT`);
    }
    if (columns.includes("receivedAt")) {
      const ric = columns.includes("ric")
        ? "ric"
        : "json_extract(rics, '$[0]')";
      opened.execSync(`
        ALTER TABLE messages ADD COLUMN receptions TEXT NOT NULL DEFAULT '[]';
        UPDATE messages SET receptions = json_array(json_object('ric', ${ric}, 'time', receivedAt));
        ALTER TABLE messages DROP COLUMN receivedAt;
        ALTER TABLE messages DROP COLUMN ${columns.includes("ric") ? "ric" : "rics"};
      `);
    }
    if (
      opened.getFirstSync<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'history'",
      )
    ) {
      opened.execSync(`
            INSERT INTO approval (uid) SELECT uid FROM history;
            INSERT INTO messages
              (id, receptions, function, type, content, location)
            SELECT
              json_extract(value, '$.id'),
              json_array(json_object('ric', json_extract(value, '$.ric'), 'time', json_extract(value, '$.receivedAt'))),
              json_extract(value, '$.function'),
              json_extract(value, '$.type'), json_extract(value, '$.content'),
              json_extract(value, '$.location')
            FROM history, json_each(history.messages);
            DROP TABLE history;
          `);
    }
    // Reload history once to remove the hard-deleted monthly test event.
    if (version < 6) opened.execSync("DELETE FROM sync_state");
    opened.execSync("PRAGMA user_version = 7");
  });
}
