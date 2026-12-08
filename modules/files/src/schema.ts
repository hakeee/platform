import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const filesFile = sqliteTable(
  "files_file",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
    uploadedBy: integer("uploaded_by"),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("files_file_org_idx").on(t.orgId), index("files_file_hash_idx").on(t.orgId, t.sha256)],
);

export const filesLink = sqliteTable(
  "files_link",
  {
    fileId: integer("file_id")
      .notNull()
      .references(() => filesFile.id, { onDelete: "cascade" }),
    orgId: integer("org_id").notNull(),
    ref: text("ref").notNull(),
    /** Shown to the client this record is (or is about) in the portal. */
    shared: integer("shared", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.fileId, t.ref] }), index("files_link_ref_idx").on(t.ref)],
);
