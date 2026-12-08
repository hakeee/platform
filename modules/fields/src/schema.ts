import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** An org's fields for one record type. */
export const fieldsDefinition = sqliteTable(
  "fields_definition",
  {
    orgId: integer("org_id").notNull(),
    type: text("type").notNull(),
    fields: text("fields").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.type] })],
);

/** One record's values, by field key. */
export const fieldsValue = sqliteTable(
  "fields_value",
  {
    orgId: integer("org_id").notNull(),
    ref: text("ref").notNull(),
    values: text("values").notNull(),
    updatedAt: integer("updated_at").notNull(),
    updatedBy: integer("updated_by"),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.ref] })],
);
