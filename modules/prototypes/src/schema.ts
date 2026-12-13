import { blob, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * A prototype: a sketch (draft) or one in use. Status, tier and times are plain (limits, suggestions and metrics read
 * them while locked); what it is (the bundle, the ideas it came from) is encrypted with the person's vault
 * (`payload`). The installed lists, grants and the code's hash are ids and kinds only.
 */
export const prototypesPrototype = sqliteTable(
  "prototypes_prototype",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    status: text("status", { enum: ["generating", "draft", "failed", "installed", "removed", "discarded"] }).notNull(),
    origin: text("origin", { enum: ["suggested", "asked", "template", "revision"] }).notNull(),
    tier: text("tier", { enum: ["bundle", "code"] })
      .notNull()
      .default("bundle"),
    /** JSON, encrypted: { bundle, ideas, request, error }. */
    payload: blob("payload", { mode: "buffer" }).notNull(),
    /** Capture entries it was sketched from (JSON ids), so they aren't suggested again. */
    ideaIds: text("idea_ids").notNull().default("[]"),
    /** What installing made: { lists: { key: id }, pinItemId, reminderIds } (JSON). */
    installed: text("installed").notNull().default("{}"),
    /** What its code may do (JSON `Grant[]`). */
    grants: text("grants").notNull().default("[]"),
    /** SHA-256 of the installed code: anything else never runs. */
    codeHash: text("code_hash"),
    replacesId: integer("replaces_id"),
    templateId: integer("template_id"),
    createdAt: integer("created_at").notNull(),
    installedAt: integer("installed_at"),
    removedAt: integer("removed_at"),
    lastUsedAt: integer("last_used_at"),
    lastUsedDay: text("last_used_day"),
    usedDays: integer("used_days").notNull().default(0),
  },
  (t) => [index("prototypes_prototype_user_idx").on(t.orgId, t.userId, t.status)],
);

/** What a person keeps on a prototype's page or its code keeps (`store`): notes, prompt answers, small values. Encrypted. */
export const prototypesData = sqliteTable(
  "prototypes_data",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    prototypeId: integer("prototype_id").notNull(),
    /** `note:<key>`, `answer:<key>`, `app:<key>`. */
    key: text("key").notNull(),
    value: blob("value", { mode: "buffer" }).notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("prototypes_data_key_idx").on(t.prototypeId, t.key)],
);

/** A reminder piece, installed: when (plain, to compute "due" while locked) and its text (encrypted). */
export const prototypesReminder = sqliteTable(
  "prototypes_reminder",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    prototypeId: integer("prototype_id").notNull(),
    text: blob("text", { mode: "buffer" }).notNull(),
    /** Weekdays, 0 = Sunday: `0,6`. */
    weekdays: text("weekdays").notNull(),
    /** `HH:MM`, in `time_zone`. */
    time: text("time").notNull(),
    timeZone: text("time_zone").notNull(),
    doneAt: integer("done_at"),
    sentAt: integer("sent_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("prototypes_reminder_user_idx").on(t.orgId, t.userId)],
);

/** What a prototype's code did: operation and outcome, never contents. The latest 200 per prototype. */
export const prototypesActivity = sqliteTable(
  "prototypes_activity",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    prototypeId: integer("prototype_id").notNull(),
    op: text("op").notNull(),
    outcome: text("outcome", { enum: ["ok", "denied", "error"] }).notNull(),
    at: integer("at").notNull(),
  },
  (t) => [index("prototypes_activity_idx").on(t.prototypeId, t.at)],
);

/** A person's own model for sketches: an OpenAI-compatible server and key (the key encrypted with their vault), and a budget. */
export const prototypesSettings = sqliteTable(
  "prototypes_settings",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    ownBaseUrl: text("own_base_url"),
    ownModel: text("own_model"),
    ownKey: blob("own_key", { mode: "buffer" }),
    ownFor: text("own_for", { enum: ["code", "everything"] })
      .notNull()
      .default("code"),
    monthlyTokens: integer("monthly_tokens"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("prototypes_settings_user_idx").on(t.orgId, t.userId)],
);

/** Tokens used per person and month: all of them, and their own provider's (what the budget counts). */
export const prototypesUsage = sqliteTable(
  "prototypes_usage",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    /** `YYYY-MM`. */
    month: text("month").notNull(),
    tokens: integer("tokens").notNull().default(0),
    ownTokens: integer("own_tokens").notNull().default(0),
  },
  (t) => [uniqueIndex("prototypes_usage_idx").on(t.orgId, t.userId, t.month)],
);

/**
 * A prototype offered to the app's owner. What's here is plain on purpose: it's the description (pieces, code)
 * the person chose to share, never their data; the idea text and their name only if they chose.
 */
export const prototypesShare = sqliteTable(
  "prototypes_share",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    prototypeId: integer("prototype_id").notNull(),
    status: text("status", { enum: ["pending", "published", "graduated", "declined", "withdrawn"] }).notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    /** The bundle (JSON). */
    spec: text("spec").notNull(),
    idea: text("idea"),
    creditUserId: integer("credit_user_id"),
    codeHash: text("code_hash"),
    note: text("note"),
    createdAt: integer("created_at").notNull(),
    decidedAt: integer("decided_at"),
    decidedBy: integer("decided_by"),
  },
  (t) => [index("prototypes_share_idx").on(t.orgId, t.status)],
);

/** A published template: anyone in the org installs it with their own grants, its code pinned by hash. */
export const prototypesTemplate = sqliteTable(
  "prototypes_template",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    shareId: integer("share_id").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    spec: text("spec").notNull(),
    codeHash: text("code_hash"),
    creditUserId: integer("credit_user_id"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("prototypes_template_idx").on(t.orgId)],
);
