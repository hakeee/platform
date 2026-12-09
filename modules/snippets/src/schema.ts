import { blob, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const snippetsSnippet = sqliteTable(
  "snippets_snippet",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Null = the shared library. */
    orgId: integer("org_id"),
    /** Set: a private page, only this person sees it (in its org), with its subpages. */
    ownerId: integer("owner_id"),
    /** Set: an org page kept for one division (the app's), with its subpages. */
    divisionId: integer("division_id"),
    /** The page it's under (same library); null = top level. */
    parentId: integer("parent_id"),
    /** An emoji. */
    icon: text("icon"),
    /** JSON `{ lang: text }`. */
    title: text("title").notNull(),
    /** JSON `{ lang: text }`: the content as plain text (for search, and what the picker inserts). */
    body: text("body").notNull(),
    /** JSON `{ lang: Block[] }`; null for snippets written before pages (read from `body`). */
    content: text("content"),
    /** JSON string array. */
    tags: text("tags").notNull().default("[]"),
    sort: integer("sort").notNull().default(0),
    /** Saves of the content, for merging people's edits made at the same time. */
    version: integer("version").notNull().default(0),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    createdBy: integer("created_by"),
    updatedBy: integer("updated_by"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("snippets_snippet_org_idx").on(t.orgId), index("snippets_snippet_parent_idx").on(t.parentId)],
);

/** A person's favourite pages, per org (shared pages too). */
export const snippetsFavorite = sqliteTable(
  "snippets_favorite",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    userId: integer("user_id").notNull(),
    snippetId: integer("snippet_id")
      .notNull()
      .references(() => snippetsSnippet.id, { onDelete: "cascade" }),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("snippets_favorite_unique").on(t.orgId, t.userId, t.snippetId)],
);

/**
 * Vectors of pages' sections for search by meaning (`createSnippetsServer({ embedder })`), by the text's
 * hash and the model that made them. A page's go when it changes or goes.
 */
export const snippetsEmbedding = sqliteTable(
  "snippets_embedding",
  {
    /** The page's org; null for the shared library. */
    orgId: integer("org_id"),
    snippetId: integer("snippet_id")
      .notNull()
      .references(() => snippetsSnippet.id, { onDelete: "cascade" }),
    model: text("model").notNull(),
    /** SHA-256 of the embedded text (`embeddingText`). */
    hash: text("hash").notNull(),
    /** Float32 values. */
    vector: blob("vector", { mode: "buffer" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.snippetId, t.model, t.hash] })],
);
