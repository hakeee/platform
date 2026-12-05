import { blob, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const notesNote = sqliteTable(
  "notes_note",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    target: text("target").notNull(),
    /** Null once the author's account is erased (shared notes are kept). */
    authorId: integer("author_id"),
    visibility: text("visibility", { enum: ["private", "staff", "client"] }).notNull(),
    status: text("status", { enum: ["draft", "final"] })
      .notNull()
      .default("final"),
    authorShown: integer("author_shown", { mode: "boolean" }).notNull().default(true),
    /** Shared notes. */
    text: text("text"),
    /** Private notes, encrypted with the author's vault scope. */
    ciphertext: blob("ciphertext", { mode: "buffer" }),
    snippetIds: text("snippet_ids").notNull().default("[]"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    sentAt: integer("sent_at"),
  },
  (t) => [index("notes_note_target_idx").on(t.orgId, t.target), index("notes_note_author_idx").on(t.authorId)],
);
