import { blob, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** One row per person and org: what attune learned (encrypted with the person's vault) and whether it may learn. */
export const attunePerson = sqliteTable(
  "attune_person",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    /** Usage counts per page, command and choice by day and part of the day, and recent places: JSON, encrypted. */
    data: blob("data", { mode: "buffer" }),
    /** The first day anything was recorded (`YYYY-MM-DD`): suggestions wait until there's enough to go on. */
    firstDay: text("first_day"),
    paused: integer("paused", { mode: "boolean" }).notNull().default(false),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("attune_person_user_idx").on(t.orgId, t.userId)],
);

/**
 * A change, suggested or made: kind, status and times in the clear (limits and metrics read them while
 * locked), what it's about and why encrypted (`payload`: target, when, reason, subject).
 */
export const attuneItem = sqliteTable(
  "attune_item",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    userId: integer("user_id").notNull(),
    kind: text("kind", { enum: ["pin", "hide", "knob", "source"] }).notNull(),
    surface: text("surface").notNull(),
    status: text("status", { enum: ["proposed", "accepted", "later", "never", "undone"] }).notNull(),
    origin: text("origin", { enum: ["suggested", "manual"] }).notNull(),
    payload: blob("payload", { mode: "buffer" }).notNull(),
    /** "Not now" so far; each waits twice as long as the one before. */
    snoozes: integer("snoozes").notNull().default(0),
    /** Not suggested again before this (ms). */
    notBefore: integer("not_before"),
    createdAt: integer("created_at").notNull(),
    /** When it was last shown as a suggestion. */
    proposedAt: integer("proposed_at"),
    decidedAt: integer("decided_at"),
    /** When it was accepted (kept after an undo, for "accepted, then undone"). */
    acceptedAt: integer("accepted_at"),
  },
  (t) => [index("attune_item_user_idx").on(t.orgId, t.userId, t.status)],
);
