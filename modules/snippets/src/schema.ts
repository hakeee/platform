import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const snippetsSnippet = sqliteTable(
  "snippets_snippet",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Null = the shared library. */
    orgId: integer("org_id"),
    /** JSON `{ lang: text }`. */
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** JSON string array. */
    tags: text("tags").notNull().default("[]"),
    sort: integer("sort").notNull().default(0),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    createdBy: integer("created_by"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("snippets_snippet_org_idx").on(t.orgId)],
);
