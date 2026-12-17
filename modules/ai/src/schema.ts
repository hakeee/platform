import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const aiSetting = sqliteTable("ai_setting", {
  orgId: integer("org_id").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  allowCloud: integer("allow_cloud", { mode: "boolean" }).notNull().default(false),
  consentBy: integer("consent_by"),
  consentAt: integer("consent_at"),
  consentText: text("consent_text"),
  /** JSON string[]: the app's tasks switched off here. */
  disabledTasks: text("disabled_tasks").notNull().default("[]"),
  /** JSON string[]: sources (contract ids) the AI may not read here. */
  disabledSources: text("disabled_sources").notNull().default("[]"),
  /** People's say over their details (the app's `consent`): only with a yes, or unless a no. */
  subjects: text("subjects", { enum: ["optIn", "optOut"] })
    .notNull()
    .default("optIn"),
  /** The org's picker choice for text drafts: a router model id ("provider/model"), or null for auto. */
  textModel: text("text_model"),
  /** The org's picker choice for dictation: a router model id, or null for auto. */
  speechModel: text("speech_model"),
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

/** System prompts people write: the org's (`ownerId` null) or someone's own. */
export const aiPrompt = sqliteTable(
  "ai_prompt",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    /** Null: the whole org sees it; else only this user. */
    ownerId: integer("owner_id"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    system: text("system").notNull(),
    /** Draw on the knowledge base by default. */
    knowledge: integer("knowledge", { mode: "boolean" }).notNull().default(false),
    /** JSON string[]: only pages with these tags. */
    knowledgeTags: text("knowledge_tags").notNull().default("[]"),
    createdBy: integer("created_by"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("ai_prompt_org_idx").on(t.orgId, t.ownerId)],
);

/** A person's kept Assistant conversation: its turns as JSON, private to them. */
export const aiConversation = sqliteTable(
  "ai_conversation",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    userId: integer("user_id").notNull(),
    title: text("title").notNull(),
    prompt: text("prompt").notNull(),
    /** JSON string[]: the records attached. */
    context: text("context").notNull().default("[]"),
    /** JSON: the turns, answers with what they drew on. */
    messages: text("messages").notNull().default("[]"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("ai_conversation_user_idx").on(t.orgId, t.userId, t.updatedAt)],
);
