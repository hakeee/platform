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
