import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const aiSetting = sqliteTable("ai_setting", {
  orgId: integer("org_id").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  allowCloud: integer("allow_cloud", { mode: "boolean" }).notNull().default(false),
  consentBy: integer("consent_by"),
  consentAt: integer("consent_at"),
  consentText: text("consent_text"),
});

/** One row per call: sizes and timings, never text. */
export const aiUsage = sqliteTable(
  "ai_usage",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    userId: integer("user_id"),
    task: text("task").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    kind: text("kind").notNull(),
    ms: integer("ms").notNull(),
    inputChars: integer("input_chars").notNull(),
    outputChars: integer("output_chars").notNull(),
    ok: integer("ok", { mode: "boolean" }).notNull(),
    error: text("error"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("ai_usage_org_idx").on(t.orgId, t.createdAt)],
);
