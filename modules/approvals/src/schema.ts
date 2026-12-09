import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const approvalsRequest = sqliteTable(
  "approvals_request",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    kind: text("kind"),
    about: text("about"),
    title: text("title").notNull(),
    details: text("details").notNull().default(""),
    requestedBy: integer("requested_by").notNull(),
    mode: text("mode", { enum: ["any", "all"] }).notNull(),
    status: text("status", { enum: ["pending", "approved", "rejected", "cancelled"] }).notNull(),
    createdAt: integer("created_at").notNull(),
    decidedAt: integer("decided_at"),
  },
  (t) => [index("approvals_request_org_idx").on(t.orgId, t.status), index("approvals_request_about_idx").on(t.orgId, t.about)],
);

/** One person asked on a request, and their decision. */
export const approvalsStep = sqliteTable(
  "approvals_step",
  {
    orgId: integer("org_id").notNull(),
    requestId: integer("request_id").notNull(),
    userId: integer("user_id").notNull(),
    decision: text("decision", { enum: ["approved", "rejected"] }),
    comment: text("comment").notNull().default(""),
    decidedAt: integer("decided_at"),
  },
  (t) => [primaryKey({ columns: [t.requestId, t.userId] }), index("approvals_step_user_idx").on(t.orgId, t.userId)],
);
