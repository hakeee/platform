import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** Orgs are global: this module's tables carry no org scope, they define it. */
export const orgsOrg = sqliteTable("orgs_org", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  kind: text("kind").notNull().default("org"),
  settings: text("settings").notNull().default("{}"),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at").notNull(),
});

export const orgsDivision = sqliteTable(
  "orgs_division",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id")
      .notNull()
      .references(() => orgsOrg.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color"),
    sort: integer("sort").notNull().default(0),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [index("orgs_division_org_idx").on(t.orgId)],
);

export const orgsMember = sqliteTable(
  "orgs_member",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id")
      .notNull()
      .references(() => orgsOrg.id, { onDelete: "cascade" }),
    userId: integer("user_id").notNull(),
    attributes: text("attributes").notNull().default("{}"),
    activeFrom: text("active_from"),
    activeTo: text("active_to"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("orgs_member_org_user_idx").on(t.orgId, t.userId), index("orgs_member_user_idx").on(t.userId)],
);

export const orgsMemberDivision = sqliteTable(
  "orgs_member_division",
  {
    memberId: integer("member_id")
      .notNull()
      .references(() => orgsMember.id, { onDelete: "cascade" }),
    orgId: integer("org_id").notNull(),
    divisionId: integer("division_id")
      .notNull()
      .references(() => orgsDivision.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.memberId, t.divisionId] })],
);
