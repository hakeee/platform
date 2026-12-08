import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Magic links: only a hash of the token is kept; each works once, until `expires_at`. */
export const portalLink = sqliteTable(
  "portal_link",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    /** The client, `type:id`. */
    subject: text("subject").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    /** The address it went to, masked (`a***@example.com`). */
    sentTo: text("sent_to").notNull(),
    /** Null when a rule sent it, or once the sender's account is erased. */
    createdBy: integer("created_by"),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    usedAt: integer("used_at"),
  },
  (t) => [index("portal_link_subject_idx").on(t.orgId, t.subject)],
);

/** Client sessions, behind an HttpOnly cookie; only a hash of its token is kept. */
export const portalSession = sqliteTable(
  "portal_session",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    subject: text("subject").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    linkId: integer("link_id"),
    createdAt: integer("created_at").notNull(),
    lastSeenAt: integer("last_seen_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    endedAt: integer("ended_at"),
  },
  (t) => [index("portal_session_subject_idx").on(t.orgId, t.subject)],
);
