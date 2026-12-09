import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const reportsDashboard = sqliteTable(
  "reports_dashboard",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    name: text("name").notNull(),
    tiles: text("tiles").notNull().default("[]"),
    updatedBy: integer("updated_by"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("reports_dashboard_org_idx").on(t.orgId)],
);
