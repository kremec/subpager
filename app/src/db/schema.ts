import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { PagerMessage } from "@/pager/types";
import type { SpinEvent } from "@shared/pager-event";

export const eventsTable = sqliteTable("events", {
  id: text().primaryKey().notNull(),
  receptions: text({ mode: "json" })
    .$type<PagerMessage["receptions"]>()
    .notNull(),
  content: text().notNull(),
  location: text(),
  spinEvent: text({ mode: "json" }).$type<SpinEvent>(),
});

export const syncStateTable = sqliteTable("sync_state", {
  slot: integer().primaryKey(),
  seconds: integer().notNull(),
  nanoseconds: integer().notNull(),
});
