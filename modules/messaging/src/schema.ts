import { blob, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const messagingMessage = sqliteTable(
  "messaging_message",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    to: text("to").notNull(),
    toName: text("to_name"),
    fromAddress: text("from_address"),
    replyTo: text("reply_to"),
    subject: text("subject").notNull(),
    text: text("text").notNull(),
    language: text("language").notNull(),
    template: text("template").notNull(),
    ref: text("ref"),
    subjectRef: text("subject_ref"),
    status: text("status", { enum: ["queued", "sent", "failed", "held"] }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    nextAttemptAt: integer("next_attempt_at"),
    /** JSON array of secret values in the text, wiped once sent. */
    secrets: text("secrets"),
    createdBy: integer("created_by"),
    createdAt: integer("created_at").notNull(),
    sentAt: integer("sent_at"),
  },
  (t) => [
    index("messaging_message_org_idx").on(t.orgId, t.status),
    index("messaging_message_subject_idx").on(t.subjectRef),
    index("messaging_message_ref_idx").on(t.ref),
  ],
);

export const messagingTemplate = sqliteTable(
  "messaging_template",
  {
    orgId: integer("org_id").notNull().default(0),
    key: text("key").notNull(),
    language: text("language").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.key, t.language] })],
);

export const messagingAttachment = sqliteTable(
  "messaging_attachment",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    messageId: integer("message_id")
      .notNull()
      .references(() => messagingMessage.id, { onDelete: "cascade" }),
    orgId: integer("org_id").notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    data: blob("data", { mode: "buffer" }).notNull(),
  },
  (t) => [index("messaging_attachment_message_idx").on(t.messageId)],
);
