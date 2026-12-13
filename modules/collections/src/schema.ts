import { blob, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** A person's collection: its name and fields (form fields as JSON) in the clear, so it can be named while locked. */
export const collectionsCollection = sqliteTable(
  "collections_collection",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    ownerId: integer("owner_id").notNull(),
    name: text("name").notNull(),
    fields: text("fields").notNull().default("[]"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("collections_collection_owner_idx").on(t.orgId, t.ownerId)],
);

/** An entry: its answers (JSON) encrypted with the owner's vault. */
export const collectionsEntry = sqliteTable(
  "collections_entry",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    collectionId: integer("collection_id")
      .notNull()
      .references(() => collectionsCollection.id, { onDelete: "cascade" }),
    ownerId: integer("owner_id").notNull(),
    values: blob("values", { mode: "buffer" }).notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("collections_entry_collection_idx").on(t.orgId, t.collectionId, t.createdAt)],
);
