import { blob, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** Entries as they arrive: sealed on the device to the person's capture scope, opened by `settle`. */
export const captureSealed = sqliteTable(
  "capture_sealed",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    /** The device's id for the entry: a resend is skipped. */
    clientId: text("client_id").notNull(),
    sealed: blob("sealed", { mode: "buffer" }).notNull(),
    receivedAt: integer("received_at").notNull(),
  },
  (t) => [uniqueIndex("capture_sealed_client_idx").on(t.userId, t.clientId)],
);

/** Opened entries, text encrypted with the person's vault. */
export const captureEntry = sqliteTable(
  "capture_entry",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    clientId: text("client_id"),
    kind: text("kind").notNull(),
    text: blob("text", { mode: "buffer" }).notNull(),
    status: text("status", { enum: ["open", "done"] })
      .notNull()
      .default("open"),
    capturedAt: integer("captured_at").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("capture_entry_user_idx").on(t.orgId, t.userId, t.status), uniqueIndex("capture_entry_client_idx").on(t.userId, t.clientId)],
);

/**
 * The device ids of entries already received, so a resend is skipped even after the entry was opened and then
 * deleted, or taken by another module (a journal). Ids only, kept for `RECEIVED_DAYS`. The same in every org.
 */
export const captureReceived = sqliteTable(
  "capture_received",
  {
    userId: integer("user_id").notNull(),
    clientId: text("client_id").notNull(),
    receivedAt: integer("received_at").notNull(),
  },
  (t) => [uniqueIndex("capture_received_client_idx").on(t.userId, t.clientId), index("capture_received_at_idx").on(t.receivedAt)],
);

/** Each person's public sealing key (not secret), so devices can seal while the vault is locked. The same in every org. */
export const captureKey = sqliteTable("capture_key", {
  userId: integer("user_id").primaryKey(),
  publicKey: blob("public_key", { mode: "buffer" }).notNull(),
  updatedAt: integer("updated_at").notNull(),
});
