import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const activityComment = sqliteTable(
  "activity_comment",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    target: text("target").notNull(),
    parentId: integer("parent_id"),
    authorId: integer("author_id"),
    text: text("text").notNull(),
    mentions: text("mentions").notNull().default("[]"),
    createdAt: integer("created_at").notNull(),
    editedAt: integer("edited_at"),
  },
  (t) => [index("activity_comment_target_idx").on(t.orgId, t.target)],
);

/** Another module's event, kept on the record it was about. */
export const activityEntry = sqliteTable(
  "activity_entry",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    target: text("target").notNull(),
    /** `module.event`. */
    source: text("source").notNull(),
    payload: text("payload").notNull(),
    actorId: integer("actor_id"),
    at: integer("at").notNull(),
  },
  (t) => [index("activity_entry_target_idx").on(t.orgId, t.target, t.at)],
);
