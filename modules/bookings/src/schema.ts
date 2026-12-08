import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const bookingsResource = sqliteTable(
  "bookings_resource",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull().default(""),
    description: text("description").notNull().default(""),
    capacity: integer("capacity").notNull().default(1),
    /** `{ from, to, days }` as JSON. */
    open: text("open").notNull(),
    color: text("color"),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("bookings_resource_org_idx").on(t.orgId)],
);

export const bookingsBooking = sqliteTable(
  "bookings_booking",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    resourceId: integer("resource_id")
      .notNull()
      .references(() => bookingsResource.id, { onDelete: "cascade" }),
    seriesId: integer("series_id"),
    date: text("date").notNull(),
    time: text("time").notNull(),
    durationMinutes: integer("duration_minutes").notNull(),
    startsAt: integer("starts_at").notNull(),
    endsAt: integer("ends_at").notNull(),
    title: text("title").notNull(),
    notes: text("notes").notNull().default(""),
    about: text("about"),
    people: text("people").notNull().default("[]"),
    status: text("status", { enum: ["confirmed", "waitlisted", "cancelled"] }).notNull(),
    bookedBy: integer("booked_by"),
    createdAt: integer("created_at").notNull(),
    cancelledAt: integer("cancelled_at"),
  },
  (t) => [
    index("bookings_booking_resource_idx").on(t.resourceId, t.date),
    index("bookings_booking_org_idx").on(t.orgId, t.startsAt),
    index("bookings_booking_about_idx").on(t.about),
  ],
);
