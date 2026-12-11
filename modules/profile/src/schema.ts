import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** A person's own settings, the same in every org (a global table). */
export const profilePerson = sqliteTable("profile_person", {
  userId: integer("user_id").primaryKey(),
  language: text("language"),
  updatedAt: integer("updated_at").notNull(),
});
