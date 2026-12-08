import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** VAPID keys generated on first start when the app passes none (one row). */
export const pushVapid = sqliteTable("push_vapid", {
  id: integer("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
});

export const pushSubscription = sqliteTable(
  "push_subscription",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id").notNull(),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: integer("created_at").notNull(),
    lastOkAt: integer("last_ok_at"),
  },
  (t) => [index("push_subscription_user_idx").on(t.userId)],
);

/**
 * The in-app inbox: what `notify` sent, kept per person and org so the app can show it (`NotificationBell`,
 * the notifications page) whether or not a browser was subscribed.
 */
export const pushNotification = sqliteTable(
  "push_notification",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    userId: integer("user_id").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    url: text("url"),
    tag: text("tag"),
    createdAt: integer("created_at").notNull(),
    readAt: integer("read_at"),
  },
  (t) => [index("push_notification_user_idx").on(t.userId, t.orgId, t.createdAt)],
);
