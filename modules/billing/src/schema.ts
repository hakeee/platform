import { blob, index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** The seller's details and numbering, one row per org. */
export const billingSettings = sqliteTable("billing_settings", {
  orgId: integer("org_id").primaryKey(),
  data: text("data").notNull(),
});

/** The logo on an org's invoices: always the current one, also on invoices issued before it. */
export const billingLogo = sqliteTable("billing_logo", {
  orgId: integer("org_id").primaryKey(),
  mimeType: text("mime_type", { enum: ["image/png", "image/jpeg"] }).notNull(),
  data: blob("data", { mode: "buffer" }).notNull(),
});

export const billingItem = sqliteTable(
  "billing_item",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    name: text("name").notNull(),
    unit: text("unit").notNull().default(""),
    unitPrice: real("unit_price").notNull(),
    vatRate: real("vat_rate").notNull(),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [index("billing_item_org_idx").on(t.orgId)],
);

export const billingInvoice = sqliteTable(
  "billing_invoice",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    kind: text("kind", { enum: ["invoice", "credit"] }).notNull(),
    number: text("number"),
    /** The series' period the number belongs to (`2026`, `2026-12`, `all`). */
    series: text("series"),
    seq: integer("seq"),
    status: text("status", { enum: ["draft", "issued", "paid", "void"] }).notNull(),
    about: text("about"),
    customer: text("customer").notNull(),
    issueDate: text("issue_date").notNull(),
    taxableDate: text("taxable_date").notNull(),
    dueDate: text("due_date").notNull(),
    currency: text("currency").notNull(),
    lines: text("lines").notNull().default("[]"),
    /** The seller's details frozen when issued. */
    seller: text("seller"),
    creditFor: integer("credit_for"),
    notes: text("notes").notNull().default(""),
    sentAt: integer("sent_at"),
    sentTo: text("sent_to"),
    createdBy: integer("created_by"),
    createdAt: integer("created_at").notNull(),
    issuedAt: integer("issued_at"),
  },
  (t) => [
    index("billing_invoice_org_idx").on(t.orgId, t.status),
    index("billing_invoice_about_idx").on(t.orgId, t.about),
    uniqueIndex("billing_invoice_number_idx").on(t.orgId, t.kind, t.series, t.seq),
  ],
);

export const billingPayment = sqliteTable(
  "billing_payment",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull(),
    invoiceId: integer("invoice_id")
      .notNull()
      .references(() => billingInvoice.id, { onDelete: "cascade" }),
    amount: real("amount").notNull(),
    date: text("date").notNull(),
    note: text("note").notNull().default(""),
    recordedBy: integer("recorded_by"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("billing_payment_invoice_idx").on(t.invoiceId)],
);
