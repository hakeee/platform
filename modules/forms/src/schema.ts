import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const formsForm = sqliteTable(
  "forms_form",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    fields: text("fields").notNull().default("[]"),
    version: integer("version").notNull().default(1),
    portal: integer("portal", { mode: "boolean" }).notNull().default(false),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("forms_form_org_idx").on(t.orgId)],
);

export const formsSubmission = sqliteTable(
  "forms_submission",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    formId: integer("form_id")
      .notNull()
      .references(() => formsForm.id, { onDelete: "cascade" }),
    formVersion: integer("form_version").notNull(),
    /** The form's name and fields as they were. */
    formName: text("form_name").notNull(),
    fields: text("fields").notNull(),
    about: text("about"),
    answers: text("answers").notNull(),
    via: text("via", { enum: ["staff", "portal"] }).notNull(),
    submittedBy: integer("submitted_by"),
    signedBy: text("signed_by"),
    hash: text("hash").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("forms_submission_form_idx").on(t.formId), index("forms_submission_about_idx").on(t.orgId, t.about)],
);

export const formsRequest = sqliteTable(
  "forms_request",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    formId: integer("form_id")
      .notNull()
      .references(() => formsForm.id, { onDelete: "cascade" }),
    about: text("about").notNull(),
    due: text("due"),
    status: text("status", { enum: ["open", "done", "cancelled"] }).notNull(),
    requestedBy: integer("requested_by"),
    submissionId: integer("submission_id"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("forms_request_about_idx").on(t.orgId, t.about)],
);
