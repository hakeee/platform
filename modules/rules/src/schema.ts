import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const rulesRule = sqliteTable(
  "rules_rule",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    name: text("name").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    trigger: text("trigger").notNull(),
    /** Schedules and date triggers: when (JSON, see `timing` in the contract). */
    timing: text("timing").notNull().default("{}"),
    /** Schedules and date triggers: due times up to here are done. */
    checkedAt: integer("checked_at"),
    conditions: text("conditions").notNull().default("[]"),
    actions: text("actions").notNull().default("[]"),
    failures: integer("failures").notNull().default(0),
    createdBy: integer("created_by"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("rules_rule_trigger_idx").on(t.orgId, t.trigger)],
);

export const rulesRun = sqliteTable(
  "rules_run",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    ruleId: integer("rule_id")
      .notNull()
      .references(() => rulesRule.id, { onDelete: "cascade" }),
    orgId: integer("org_id").notNull(),
    eventId: text("event_id").notNull(),
    status: text("status", { enum: ["ok", "failed", "skipped"] }).notNull(),
    error: text("error"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("rules_run_once_idx").on(t.ruleId, t.eventId)],
);
