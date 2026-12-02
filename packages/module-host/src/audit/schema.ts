import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// vault-service's `user` table, redeclared for the foreign keys only (not exported, so drizzle-kit doesn't
// generate it - vault-service owns it).
const user = sqliteTable("user", { id: integer("id").primaryKey() });

/** The security audit trail (see the audit contract). Ids only; pruned after the retention. */
export const auditEvent = sqliteTable(
  "audit_event",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
    actorId: integer("actor_id").references(() => user.id),
    action: text("action").notNull(),
    outcome: text("outcome").notNull(),
    targetUserId: integer("target_user_id").references(() => user.id),
    email: text("email"),
    ip: text("ip"),
    detail: text("detail"),
    /** Null for install-wide events (logins, the vault) and in apps without orgs. */
    orgId: integer("org_id"),
  },
  (t) => [
    index("audit_event_at_idx").on(t.at),
    index("audit_event_actor_idx").on(t.actorId),
    index("audit_event_target_idx").on(t.targetUserId),
    index("audit_event_org_idx").on(t.orgId),
  ],
);
