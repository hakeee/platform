import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const timeEntry = sqliteTable(
  "time_entry",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    userId: integer("user_id").notNull(),
    date: text("date").notNull(),
    minutes: integer("minutes").notNull(),
    about: text("about"),
    note: text("note").notNull().default(""),
    billable: integer("billable", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("time_entry_user_idx").on(t.orgId, t.userId, t.date), index("time_entry_about_idx").on(t.orgId, t.about)],
);

/** A person's running timer, one per org. */
export const timeTimer = sqliteTable(
  "time_timer",
  {
    orgId: integer("org_id").notNull(),
    userId: integer("user_id").notNull(),
    startedAt: integer("started_at").notNull(),
    about: text("about"),
    note: text("note").notNull().default(""),
    billable: integer("billable", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.userId] })],
);
