import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const calendarFeed = sqliteTable(
  "calendar_feed",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    /** What its owner calls it; calendar apps show it too. */
    name: text("name").notNull().default(""),
    /** JSON `FeedPart[]`: what's in it. */
    parts: text("parts").notNull().default("[]"),
    /** sha256 of the token; the token itself is never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at"),
  },
  (t) => [index("calendar_feed_user_idx").on(t.userId)],
);
