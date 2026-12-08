import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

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

/** What a person wants per kind of notification, in an org; kinds they never changed use the app's defaults. */
export const pushPreference = sqliteTable(
  "push_preference",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    userId: integer("user_id").notNull(),
    kind: text("kind").notNull(),
    inbox: integer("inbox", { mode: "boolean" }).notNull(),
    push: integer("push", { mode: "boolean" }).notNull(),
    email: integer("email", { mode: "boolean" }).notNull(),
  },
  (t) => [uniqueIndex("push_preference_unique").on(t.orgId, t.userId, t.kind)],
);

/** A person's quiet hours (no browser pushes then), the same in every org. */
export const pushQuiet = sqliteTable("push_quiet", {
  userId: integer("user_id").primaryKey(),
  from: text("from").notNull(),
  to: text("to").notNull(),
  timeZone: text("time_zone").notNull(),
});
