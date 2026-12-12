import { sql } from "drizzle-orm";
import {
  check,
  integer,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

import type { PagerMessage } from "@/pager/types";

export const approvalTable = sqliteTable("approval", {
  uid: text().primaryKey().notNull(),
  showTestMessages: integer({ mode: "boolean" }).notNull().default(true),
  showVajaMessages: integer({ mode: "boolean" }).notNull().default(true),
  disabledRegions: text({ mode: "json" })
    .$type<string[]>()
    .notNull()
    .default([]),
});

export const messagesTable = sqliteTable("messages", {
  id: text().primaryKey().notNull(),
  receptions: text({ mode: "json" })
    .$type<PagerMessage["receptions"]>()
    .notNull(),
  function: integer().notNull(),
  type: text().$type<PagerMessage["type"]>().notNull(),
  content: text().notNull(),
  location: text(),
  spinEventId: text(),
  spinMatchStatus: text().$type<"provisional" | "confirmed">(),
});

export const spinEventsTable = sqliteTable("spin_events", {
  id: text().primaryKey().notNull(),
  title: text().notNull(),
  description: text().notNull(),
  eventAt: text().notNull(),
  municipality: text(),
  category: text(),
  reportedAtLocal: text(),
  latitude: real(),
  longitude: real(),
});

export const syncStateTable = sqliteTable(
  "sync_state",
  {
    slot: integer().primaryKey(),
    initialized: integer({ mode: "boolean" }).notNull().default(false),
    seconds: integer().notNull().default(0),
    nanoseconds: integer().notNull().default(0),
  },
  (table) => [check("single_slot", sql`${table.slot} = 1`)],
);
