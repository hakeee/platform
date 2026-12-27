import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationDueQuery, automationQuery } from "@hakeee/module-kit/automation";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { portalQuery } from "@hakeee/module-kit/portal";
import { measureQuery, metricsQuery } from "@hakeee/module-kit/metrics";
import { lookupQuery } from "@hakeee/module-kit/records";
import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A record another module owns, `type:id` (`client:4`). */
export const ref = z
  .string()
  .regex(/^[a-z][a-z0-9-]*:[^\s:]+$/)
  .max(120);
/** Money in major units, at most two decimals. */
const money = z.number().min(-100_000_000).max(100_000_000);

export const settingsDto = z.object({
  /** The seller as invoices show them. */
  name: z.string(),
  address: z.string(),
  companyId: z.string(),
  vatId: z.string(),
  vatPayer: z.boolean(),
  /** ISO country whose VAT rates and payment QR apply (`CZ`, `SK`, `SE`; others use the EPC QR). */
  country: z.string(),
  currency: z.string(),
  iban: z.string(),
  bic: z.string(),
  /** Invoice numbers: `FV{YYYY}{NNNN}` (one `{N…}` run, optional `{YYYY}`, `{YY}`, `{MM}`). */
  numberFormat: z.string(),
  creditNumberFormat: z.string(),
  dueDays: z.number(),
  /** A line printed at the bottom (registration, "Not a VAT payer"). */
  footer: z.string(),
});
export type Settings = z.infer<typeof settingsDto>;

export const itemDto = z.object({ id: z.number(), name: z.string(), unit: z.string(), unitPrice: z.number(), vatRate: z.number(), archived: z.boolean() });
export type Item = z.infer<typeof itemDto>;

export const lineInput = z.object({
  text: z.string().trim().min(1).max(300),
  quantity: z.number().min(-100_000).max(100_000),
  unit: z.string().max(20).optional(),
  /** Without VAT. */
  unitPrice: money,
  /** Percent; must be one of the country's rates on the taxable date when the seller pays VAT. */
  vatRate: z.number().min(0).max(100),
  /**
   * For a price set with VAT included (what the customer was told): the line's VAT is worked out downwards from it, so the
   * invoice totals exactly that. `unitPrice` then only shows the price without VAT. Ignored when the seller doesn't pay VAT.
   */
  unitPriceWithVat: money.optional(),
  /** What it bills, as the app names it (`entry:12`): never shown, and `billed` says which of them are on an invoice. */
  ref: ref.optional(),
});
export type LineInput = z.infer<typeof lineInput>;

export const customer = z.object({
  name: z.string().trim().min(1).max(200),
  address: z.string().max(500).optional(),
  email: z.string().max(320).optional(),
  companyId: z.string().max(40).optional(),
  vatId: z.string().max(40).optional(),
  /** The language they get their invoice in (its PDF and email). */
  language: z.string().max(5).optional(),
});
export type Customer = z.infer<typeof customer>;

export const invoiceStatus = z.enum(["draft", "issued", "paid", "void"]);
export const invoiceDto = z.object({
  id: z.number(),
  kind: z.enum(["invoice", "credit"]),
  /** Given when issued; null for drafts. */
  number: z.string().nullable(),
  status: invoiceStatus,
  /** The record it's for (`client:4`), if any. */
  about: z.string().nullable(),
  customer,
  issueDate: z.string(),
  /** Date of taxable supply: decides the VAT rates. */
  taxableDate: z.string(),
  dueDate: z.string(),
  currency: z.string(),
  lines: z.array(lineInput.extend({ unit: z.string(), base: z.number() })),
  base: z.number(),
  vat: z.number(),
  total: z.number(),
  byRate: z.array(z.object({ rate: z.number(), base: z.number(), vat: z.number() })),
  paid: z.number(),
  /** What's still to pay (0 when paid, void or a draft). */
  due: z.number(),
  /** The seller's details as they were when it was issued (now, for drafts). */
  seller: settingsDto.pick({ name: true, address: true, companyId: true, vatId: true, vatPayer: true, iban: true, bic: true, footer: true }),
  /** The invoice a credit note corrects. */
  creditFor: z.number().nullable(),
  notes: z.string(),
  /** The payment reference (the number's digits: a Czech variable symbol). */
  reference: z.string().nullable(),
  createdAt: z.string(),
  /** When it was last sent by email, and where. */
  sentAt: z.string().nullable(),
  sentTo: z.string().nullable(),
});
export type Invoice = z.infer<typeof invoiceDto>;

export const paymentDto = z.object({
  id: z.number(),
  invoiceId: z.number(),
  amount: z.number(),
  date: z.string(),
  note: z.string(),
  recordedBy: z.number().nullable(),
});
export type Payment = z.infer<typeof paymentDto>;

/** Props of the invoices on another module's record page. */
export interface RecordInvoicesProps {
  /** The record, `type:id`: its invoices, and new ones are made for it (the customer from `customerOf`). */
  about: string;
  /** Heading; default "Invoices". */
  title?: string;
}

export const invoiceFacts = z.object({
  orgId: z.number(),
  invoiceId: z.number(),
  ref: z.string(),
  kind: z.enum(["invoice", "credit"]),
  number: z.string(),
  about: z.string().nullable(),
  customer: z.string(),
  email: z.string().nullable(),
  total: z.number(),
  due: z.number(),
  currency: z.string(),
  dueDate: z.string(),
  at: z.number(),
});

/**
 * Invoices and credit notes, for whatever the app bills: drafts with lines
 * (from a price list or typed), VAT from the seller's country on the taxable
 * date (`@hakeee/business`), numbers from a series when issued, payments,
 * the amount still due, and the payment QR code banking apps read. An issued
 * invoice doesn't change; a credit note corrects it. `billing:manage` edits
 * the seller's details, numbering and price list, and voids invoices.
 */
export const billingContract = defineContract({
  id: "billing",
  version: 1,
  actions: ["manage"],
  queries: {
    settings: { input: z.object({}), output: settingsDto, vault: false },
    /** VAT rates allowed on a date for the seller's country (empty for non-payers: no VAT). */
    vatRates: { input: z.object({ date: isoDate }), output: z.array(z.number()), vault: false },
    items: { input: z.object({ includeArchived: z.boolean().optional() }), output: z.array(itemDto), vault: false },
    invoices: {
      input: z.object({
        about: ref.optional(),
        status: invoiceStatus.optional(),
        overdue: z.boolean().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      }),
      output: z.array(invoiceDto),
      vault: false,
    },
    invoice: { input: z.object({ id: z.number() }), output: z.object({ invoice: invoiceDto, payments: z.array(paymentDto) }), vault: false },
    /** The payment QR code's text for what's still due, or null (no IBAN, nothing due). */
    paymentQr: { input: z.object({ id: z.number() }), output: z.object({ text: z.string().nullable() }), vault: false },
    /** The logo on the invoices, as a data URL. */
    logo: { input: z.object({}), output: z.object({ dataUrl: z.string().nullable() }), vault: false },
    /** An invoice as a PDF with the logo and the payment QR code, in the customer's language (or `language`). A draft is marked as one. */
    pdf: {
      input: z.object({ id: z.number(), language: z.string().max(5).optional() }),
      output: z.object({ filename: z.string(), mimeType: z.string(), base64: z.string() }),
      vault: false,
    },
    /** Whether this app can email invoices. */
    canSend: { input: z.object({}), output: z.object({ canSend: z.boolean() }), vault: false },
    /** Which of these (`lines[].ref`) are on an invoice: drafts count, void and credited invoices don't. */
    billed: {
      input: z.object({ refs: z.array(ref).max(1000) }),
      output: z.array(z.object({ ref: z.string(), invoiceId: z.number(), number: z.string().nullable() })),
      vault: false,
    },
    /** What's outstanding in this org, in its currency. */
    summary: {
      input: z.object({}),
      output: z.object({ outstanding: z.number(), overdue: z.number(), drafts: z.number(), currency: z.string() }),
      vault: false,
    },
    /** For dashboards: invoiced and received over a period; outstanding and overdue now. */
    metrics: metricsQuery,
    measure: measureQuery,
    lookup: lookupQuery,
    context: contextQuery,
    /** For the portal: the client's issued invoices and what's due. */
    portal: portalQuery,
    automation: automationQuery,
    automationDue: automationDueQuery,
  },
  commands: {
    saveSettings: { input: settingsDto.partial(), output: settingsDto, vault: false },
    /** The logo: a PNG or JPEG as a data URL, 300 kB at most; null removes it. Needs `billing:manage`. */
    setLogo: { input: z.object({ dataUrl: z.string().max(420_000).nullable() }), output: z.object({ dataUrl: z.string().nullable() }), vault: false },
    /** Emails an issued invoice with its PDF, to the customer's address or `to`, through the app (`createBillingServer({ send })`). */
    send: { input: z.object({ id: z.number(), to: z.email().max(320).optional() }), output: invoiceDto, vault: false },
    saveItem: {
      input: z.object({
        id: z.number().optional(),
        name: z.string().trim().min(1).max(200),
        unit: z.string().max(20).optional(),
        unitPrice: money,
        vatRate: z.number().min(0).max(100),
        archived: z.boolean().optional(),
      }),
      output: itemDto,
      vault: false,
    },
    /** A new draft or changes to one; the customer comes from `customerOf` when only `about` is given. */
    saveDraft: {
      input: z.object({
        id: z.number().optional(),
        about: ref.nullable().optional(),
        customer: customer.optional(),
        issueDate: isoDate.optional(),
        taxableDate: isoDate.optional(),
        dueDate: isoDate.optional(),
        lines: z.array(lineInput).max(200).optional(),
        notes: z.string().max(2000).optional(),
      }),
      output: invoiceDto,
      vault: false,
    },
    removeDraft: { input: z.object({ id: z.number() }), output: z.object({ removed: z.boolean() }), vault: false },
    /** Gives the draft its number and freezes it. */
    issue: { input: z.object({ id: z.number() }), output: invoiceDto, vault: false },
    /** A payment towards an issued invoice; paid in full, it's paid. */
    recordPayment: {
      input: z.object({ invoiceId: z.number(), amount: money.refine((n) => n !== 0, "not zero"), date: isoDate, note: z.string().max(200).optional() }),
      output: invoiceDto,
      vault: false,
    },
    removePayment: { input: z.object({ id: z.number() }), output: invoiceDto, vault: false },
    /** A draft credit note correcting an issued invoice: its lines with the quantities negated. */
    credit: { input: z.object({ invoiceId: z.number() }), output: invoiceDto, vault: false },
    /** Voids an issued invoice nothing was paid on (the number stays used). */
    void: { input: z.object({ id: z.number() }), output: invoiceDto, vault: false },
    automate: automateCommand,
  },
  pages: {
    /** Invoices: outstanding and overdue, filters, new drafts. */
    invoices: { path: "/billing", params: z.object({}) },
    /** One invoice: edit the draft, issue it, payments, credit note, print. */
    invoice: { path: "/billing/invoices/:id", params: z.object({ id: z.coerce.number().int().positive() }) },
    /** The seller's details, numbering and the price list. */
    settings: { path: "/billing/settings", params: z.object({}) },
  },
  components: {
    /** A record's invoices with what's due, and a new one for it. */
    RecordInvoices: component<RecordInvoicesProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["settings", "items", "invoices", "invoice", "summary", "paymentQr", "logo", "billed"] },
    issued: invoiceFacts,
    /** Paid in full. */
    paid: invoiceFacts,
    voided: invoiceFacts,
  },
});
