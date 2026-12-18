import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Saved searches: a query worth coming back to, per org, optionally with an alert (a measure of its matches
 * over a window, above a threshold). The state is the alert's: `firing` from the check that found it above
 * until one finds it back at or under.
 */
export const telemetrySaved = sqliteTable(
  "telemetry_saved",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    name: text("name").notNull(),
    signal: text("signal", { enum: ["traces", "logs"] }).notNull(),
    /** The query as text (`parseQueryText`), as the search page writes it. */
    query: text("query").notNull(),
    /** Shown grouped by this key, as the search page's `by`. */
    by: text("by"),
    alertMeasure: text("alert_measure", { enum: ["count", "errors", "p95"] }),
    alertAbove: real("alert_above"),
    alertWindow: text("alert_window"),
    state: text("state", { enum: ["ok", "firing"] })
      .notNull()
      .default("ok"),
    lastValue: real("last_value"),
    checkedAt: integer("checked_at"),
    firedAt: integer("fired_at"),
    /** Null once that person is erased. */
    createdBy: integer("created_by"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("telemetry_saved_org_idx").on(t.orgId)],
);
