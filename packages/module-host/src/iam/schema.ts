import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

// vault-service's `user` table, redeclared for the foreign keys only (not
// exported, so drizzle-kit doesn't generate it - vault-service owns it).
const user = sqliteTable("user", { id: integer("id").primaryKey() });

/** Plain data on purpose: checked on every call, locked or not, and edited by admins for other users. */
export const iamPolicy = sqliteTable("iam_policy", {
  name: text("name").primaryKey(),
  description: text("description").notNull().default(""),
  document: text("document").notNull(), // JSON PolicyDocument
  managed: integer("managed", { mode: "boolean" }).notNull().default(false),
});

export const iamRole = sqliteTable("iam_role", {
  name: text("name").primaryKey(),
  description: text("description").notNull().default(""),
});

export const iamRolePolicy = sqliteTable(
  "iam_role_policy",
  {
    role: text("role")
      .notNull()
      .references(() => iamRole.name),
    policy: text("policy")
      .notNull()
      .references(() => iamPolicy.name),
  },
  (t) => [primaryKey({ columns: [t.role, t.policy] })],
);

export const iamUserRole = sqliteTable(
  "iam_user_role",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => user.id),
    role: text("role")
      .notNull()
      .references(() => iamRole.name),
    /** "manual" (given in the admin UI) or "oidc" (mapped from the IdP at each login). */
    source: text("source", { enum: ["manual", "oidc"] }).notNull(),
    /** Time-bound access: the assignment stops applying after this moment (null = no expiry). */
    until: integer("until", { mode: "timestamp_ms" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.role, t.source] })],
);

/**
 * Roles someone has in one organization only (apps with the host's `orgs`). `iam_user_role` grants apply in
 * every organization; these add to them when a call acts in `org_id`. Org ids belong to the app.
 */
export const iamOrgRole = sqliteTable(
  "iam_org_role",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => user.id),
    orgId: integer("org_id").notNull(),
    role: text("role")
      .notNull()
      .references(() => iamRole.name),
    /** Time-bound access: stops applying after this moment (null = no expiry). */
    until: integer("until", { mode: "timestamp_ms" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.orgId, t.role] })],
);

/** The one root account: always allowed everything, like AWS's root user. */
export const iamRoot = sqliteTable("iam_root", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => user.id),
});
