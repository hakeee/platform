import {
  allowedVatRates,
  country,
  formatDocumentNumber,
  isValidIban,
  lineBase,
  normalizeIban,
  numberFormatProblem,
  registeredCountries,
  seriesPeriod,
  toMajor,
  toMinor,
  totals,
} from "@hakeee/business";
import "@hakeee/business/cz";
import { epcQr } from "@hakeee/business/eu";
import "@hakeee/business/se";
import "@hakeee/business/sk";
import { OperationError, type Client } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, json, parseRef, resolveOptions, type ModuleOptions, type RefAccess } from "@hakeee/module-kit";
import { defineAutomation, type FieldSpec, type Label } from "@hakeee/module-kit/automation";
import type { ContextItem } from "@hakeee/module-kit/knowledge";
import { defineMetrics } from "@hakeee/module-kit/metrics";
import { defineRecords, matchesQuery } from "@hakeee/module-kit/records";
import { and, desc, eq, gte, inArray, lte, max, ne } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { billingContract, type Customer, type Invoice, type Item, type LineInput, type Settings } from "./contract.js";
import { checkLogo, invoicePdf } from "./pdf.js";
import * as schema from "./schema.js";

const { billingSettings, billingLogo, billingItem, billingInvoice, billingPayment } = schema;
type InvoiceRow = typeof billingInvoice.$inferSelect;
const L = (en: string, cs: string): Label => ({ en, cs });
const today = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const sum = (amounts: readonly number[]) => toMajor(amounts.reduce((s, a) => s + toMinor(a), 0));

export interface BillingOptions extends ModuleOptions {
  /**
   * Who may bill a record (`about: "client:4"`) and see its invoices: usually "may this caller see that
   * record". Records of a type with no rule are refused.
   */
  access?: Readonly<Record<string, RefAccess>>;
  /** The customer's details for a record, so a new invoice for `client:4` fills them in. */
  customerOf?: (ref: { type: string; id: string }, orgId: number) => Customer | null | Promise<Customer | null>;
  /**
   * Emails an invoice to the customer (the app's mail module), its PDF attached. `language` is the customer's. Without it, invoices
   * are downloaded or printed.
   */
  send?: (
    call: Caller,
    mail: { invoice: Invoice; to: string; language: string; file: { filename: string; mimeType: string; base64: string } },
  ) => void | Promise<void>;
  /** The language of invoices to customers without one. Default `en`. */
  defaultLanguage?: string;
  /** The country new orgs start with. Default `CZ`. */
  country?: string;
  /** Privacy: which `about` type is the client subject. Default `client`. */
  clientTarget?: string;
}

export function createBillingServer(options: BillingOptions = {}) {
  const { orgOf, now } = resolveOptions(options);
  const clientTarget = options.clientTarget ?? "client";
  const startCountry = (options.country ?? "CZ").toUpperCase();
  const defaults = (): Settings => ({
    name: "",
    address: "",
    companyId: "",
    vatId: "",
    vatPayer: false,
    country: startCountry,
    currency: country(startCountry).currency,
    iban: "",
    bic: "",
    numberFormat: "FV{YYYY}{NNNN}",
    creditNumberFormat: "DB{YYYY}{NNNN}",
    dueDays: 14,
    footer: "",
  });
  return defineServerModule({
    contract: billingContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const self = () => (ctx.use as unknown as (c: typeof billingContract) => Client<typeof billingContract>)(billingContract);

      const settingsOf = (orgId: number): Settings => {
        const row = db.select().from(billingSettings).where(eq(billingSettings.orgId, orgId)).get();
        return { ...defaults(), ...json<Partial<Settings>>(row?.data, {}) };
      };
      const allowed = async (call: Caller, about: string, mode: "read" | "write") => {
        const r = parseRef(about);
        const rule = r && options.access?.[r.type];
        return !!rule && !!r && (await rule(call, r, mode));
      };
      const mayManage = async (call: Caller) => {
        if (!(await ctx.can(call, "billing:manage"))) throw new OperationError(403, "this needs billing:manage");
      };

      const paidOf = (ids: readonly number[]) => {
        const rows = ids.length
          ? db
              .select()
              .from(billingPayment)
              .where(inArray(billingPayment.invoiceId, [...ids]))
              .all()
          : [];
        const out = new Map<number, number>();
        for (const id of ids) out.set(id, sum(rows.filter((p) => p.invoiceId === id).map((p) => p.amount)));
        return out;
      };
      const dtos = (rows: readonly InvoiceRow[]): Invoice[] => {
        const paid = paidOf(rows.map((r) => r.id));
        return rows.map((r) => {
          const seller = r.seller ? json<Settings>(r.seller, settingsOf(r.orgId)) : settingsOf(r.orgId);
          const lines = json<(LineInput & { unit?: string })[]>(r.lines, []);
          const t = totals(lines, seller.vatPayer);
          const p = paid.get(r.id) ?? 0;
          return {
            id: r.id,
            kind: r.kind,
            number: r.number,
            status: r.status,
            about: r.about,
            customer: json<Customer>(r.customer, { name: "" }),
            issueDate: r.issueDate,
            taxableDate: r.taxableDate,
            dueDate: r.dueDate,
            currency: r.currency,
            lines: lines.map((l) => ({
              ...l,
              unit: l.unit ?? "",
              vatRate: seller.vatPayer ? l.vatRate : 0,
              base: lineBase(l, seller.vatPayer),
            })),
            base: t.base,
            vat: t.vat,
            total: t.total,
            byRate: t.byRate,
            paid: p,
            due: r.status === "issued" ? toMajor(toMinor(t.total) - toMinor(p)) : 0,
            seller: {
              name: seller.name,
              address: seller.address,
              companyId: seller.companyId,
              vatId: seller.vatId,
              vatPayer: seller.vatPayer,
              iban: seller.iban,
              bic: seller.bic,
              footer: seller.footer,
            },
            creditFor: r.creditFor,
            notes: r.notes,
            reference: r.number ? r.number.replace(/\D/g, "").slice(-10) || null : null,
            createdAt: iso(r.createdAt),
            sentAt: isoOrNull(r.sentAt),
            sentTo: r.sentTo,
          };
        });
      };
      const dto = (r: InvoiceRow) => dtos([r])[0]!;
      /** The payment QR code's text for what's still due, or null (no IBAN, nothing due). */
      const qrText = (i: Invoice, orgId: number): string | null => {
        const s = settingsOf(orgId);
        if (i.due <= 0 || !i.seller.iban) return null;
        const request = {
          iban: normalizeIban(i.seller.iban),
          ...(i.seller.bic ? { bic: i.seller.bic } : {}),
          amount: i.due,
          currency: i.currency,
          reference: i.reference,
          message: i.number ?? undefined,
          dueDate: i.dueDate,
          recipient: i.seller.name,
        };
        try {
          const profile = country(s.country);
          return profile.paymentQr && profile.currency === i.currency ? profile.paymentQr(request) : i.currency === "EUR" ? epcQr(request) : null;
        } catch {
          return null;
        }
      };
      const logoOf = (orgId: number) => db.select().from(billingLogo).where(eq(billingLogo.orgId, orgId)).get();
      const logoUrl = (orgId: number) => {
        const logo = logoOf(orgId);
        return logo ? `data:${logo.mimeType};base64,${logo.data.toString("base64")}` : null;
      };
      const languageOf = (i: Invoice) => i.customer.language || (options.defaultLanguage ?? "en");
      const fileOf = async (r: InvoiceRow, language?: string) => {
        const invoice = dto(r);
        const data = await invoicePdf(invoice, { language: language ?? languageOf(invoice), logo: logoOf(r.orgId) ?? null, qr: qrText(invoice, r.orgId) });
        return { filename: `${invoice.number ?? `draft-${invoice.id}`}.pdf`, mimeType: "application/pdf", base64: Buffer.from(data).toString("base64") };
      };
      const rowFor = (call: Caller, id: number) => {
        const r = db
          .select()
          .from(billingInvoice)
          .where(and(eq(billingInvoice.id, id), eq(billingInvoice.orgId, orgOf(call))))
          .get();
        if (!r) throw new OperationError(404, "no such invoice");
        return r;
      };
      /** An invoice the caller may see: about a record they may see, or about none. */
      const invoiceFor = async (call: Caller, id: number, mode: "read" | "write" = "read") => {
        const r = rowFor(call, id);
        if (r.about && !(await allowed(call, r.about, mode))) throw new OperationError(404, "no such invoice");
        return r;
      };
      const readable = async (call: Caller, rows: readonly InvoiceRow[]) => {
        const seen = new Map<string, boolean>();
        const out: InvoiceRow[] = [];
        for (const r of rows) {
          if (r.about) {
            if (!seen.has(r.about)) seen.set(r.about, await allowed(call, r.about, "read"));
            if (!seen.get(r.about)) continue;
          }
          out.push(r);
        }
        return out;
      };
      const facts = (i: Invoice, orgId: number) => ({
        orgId,
        invoiceId: i.id,
        ref: `invoice:${i.id}`,
        kind: i.kind,
        number: i.number ?? "",
        about: i.about,
        customer: i.customer.name,
        email: i.customer.email ?? null,
        total: i.total,
        due: i.due,
        currency: i.currency,
        dueDate: i.dueDate,
        at: now(),
      });
      const changed = (call: Caller) => ctx.emit(call, "changed", {});
      /**
       * Paid in full (or more: a customer who paid too much has still paid): marked paid and announced; less again (a payment
       * removed): issued again. A credit note's total and refunds are negative, so "reached" counts the other way there.
       */
      const settle = async (call: Caller, r: InvoiceRow) => {
        const i = dto(r);
        const [paid, total] = [toMinor(i.paid), toMinor(i.total)];
        const covered = total > 0 ? paid >= total : total < 0 ? paid <= total : false;
        if (r.status === "issued" && covered) {
          const done = db.update(billingInvoice).set({ status: "paid" }).where(eq(billingInvoice.id, r.id)).returning().get();
          await ctx.emit(call, "paid", facts(dto(done), r.orgId));
          return done;
        }
        if (r.status === "paid" && !covered) return db.update(billingInvoice).set({ status: "issued" }).where(eq(billingInvoice.id, r.id)).returning().get();
        return r;
      };

      const INVOICE_FIELDS: FieldSpec<Caller>[] = [
        { path: "ref", label: L("The invoice", "Faktura"), kind: "ref", ref: "invoice" },
        { path: "number", label: L("Number", "Číslo") },
        { path: "about", label: L("For (record)", "Pro (záznam)"), kind: "ref" },
        { path: "customer", label: L("Customer", "Odběratel") },
        { path: "email", label: L("Customer's email", "E-mail odběratele") },
        { path: "total", label: L("Total", "Celkem"), kind: "number" },
        { path: "due", label: L("Still due", "Zbývá uhradit"), kind: "number" },
        { path: "currency", label: L("Currency", "Měna") },
        { path: "dueDate", label: L("Due date", "Splatnost"), kind: "date" },
      ];
      const automation = defineAutomation<Caller>({
        contract: billingContract,
        triggers: {
          issued: { label: L("An invoice is issued", "Faktura je vystavena"), fields: INVOICE_FIELDS, idFrom: ["invoiceId"] },
          paid: { label: L("An invoice is paid in full", "Faktura je uhrazena"), fields: INVOICE_FIELDS, idFrom: ["invoiceId"] },
          voided: { label: L("An invoice is voided", "Faktura je stornována"), fields: INVOICE_FIELDS, idFrom: ["invoiceId"] },
          due: {
            label: L("An unpaid invoice's due date", "Splatnost neuhrazené faktury"),
            kind: "date",
            fields: INVOICE_FIELDS,
            idFrom: ["invoiceId"],
            due: (call, dates) =>
              dtos(
                db
                  .select()
                  .from(billingInvoice)
                  .where(and(eq(billingInvoice.orgId, orgOf(call)), eq(billingInvoice.status, "issued"), inArray(billingInvoice.dueDate, [...dates])))
                  .all(),
              )
                .filter((i) => i.due > 0)
                .map((i) => ({ ...facts(i, orgOf(call)), date: i.dueDate })),
          },
        },
        actions: {
          draft: {
            label: L("Draft an invoice", "Připravit fakturu"),
            params: [
              { key: "about", label: L("For (record)", "Pro (záznam)"), kind: "ref", required: true },
              { key: "text", label: L("Line", "Položka"), kind: "text", required: true },
              { key: "amount", label: L("Price without VAT", "Cena bez DPH"), kind: "number", required: true },
              { key: "quantity", label: L("Quantity", "Množství"), kind: "number" },
              { key: "vatRate", label: L("VAT %", "DPH %"), kind: "number" },
            ],
            returns: [{ path: "ref", label: L("The draft", "Koncept"), kind: "ref", ref: "invoice" }],
            run: async (call, p) => {
              const s = settingsOf(orgOf(call));
              const rate = p.vatRate !== undefined ? Number(p.vatRate) : s.vatPayer ? country(s.country).vat.at(-1)!.standard : 0;
              const i = await self().commands.saveDraft(call, {
                about: String(p.about),
                lines: [
                  {
                    text: String(p.text).slice(0, 300),
                    quantity: p.quantity !== undefined ? Number(p.quantity) : 1,
                    unitPrice: Number(p.amount),
                    vatRate: rate,
                  },
                ],
              });
              return { ref: `invoice:${i.id}`, invoiceId: i.id };
            },
          },
          issue: {
            label: L("Issue an invoice", "Vystavit fakturu"),
            params: [{ key: "invoice", label: L("Draft", "Koncept"), kind: "ref", ref: "invoice", required: true }],
            returns: [{ path: "number", label: L("Its number", "Jeho číslo") }],
            run: async (call, p) => {
              const i = await self().commands.issue(call, { id: Number(parseRef(String(p.invoice))?.id) });
              return { number: i.number };
            },
          },
        },
      });

      const records = defineRecords<Caller>({
        invoice: {
          label: L("Invoice", "Faktura"),
          search: async (call, query, limit) =>
            dtos(
              await readable(
                call,
                db
                  .select()
                  .from(billingInvoice)
                  .where(eq(billingInvoice.orgId, orgOf(call)))
                  .orderBy(desc(billingInvoice.id))
                  .limit(500)
                  .all(),
              ),
            )
              .filter((i) => matchesQuery(`${i.number ?? ""} ${i.customer.name}`, query))
              .slice(0, limit)
              .map((i) => ({ id: i.id, label: i.number ?? `#${i.id}`, hint: `${i.customer.name} · ${i.total} ${i.currency}` })),
          get: async (call, ids) => {
            const wanted = ids.map(Number).filter(Number.isInteger);
            if (!wanted.length) return [];
            return dtos(
              await readable(
                call,
                db
                  .select()
                  .from(billingInvoice)
                  .where(and(eq(billingInvoice.orgId, orgOf(call)), inArray(billingInvoice.id, wanted)))
                  .all(),
              ),
            ).map((i) => ({ id: i.id, label: i.number ?? `#${i.id}`, hint: i.customer.name }));
          },
        },
      });

      /** Issued (and paid) invoices and credit notes the caller may see, for totals. */
      const counted = async (call: Caller, from?: string, to?: string) =>
        dtos(
          await readable(
            call,
            db
              .select()
              .from(billingInvoice)
              .where(
                and(
                  eq(billingInvoice.orgId, orgOf(call)),
                  inArray(billingInvoice.status, ["issued", "paid"]),
                  ...(from && to ? [gte(billingInvoice.issueDate, from), lte(billingInvoice.issueDate, to)] : []),
                ),
              )
              .all(),
          ),
        );
      const currencyOf = (call: Caller) => settingsOf(orgOf(call)).currency;
      const metrics = defineMetrics<Caller>(
        {
          invoiced: {
            label: L("Invoiced", "Vyfakturováno"),
            help: L("Issued invoices less credit notes, by issue date, with VAT.", "Vystavené faktury mínus dobropisy podle data vystavení, s DPH."),
            unit: "money",
            currency: currencyOf,
            points: async (call, from, to) => (await counted(call, from, to)).map((i) => ({ date: i.issueDate, value: i.total })),
          },
          received: {
            label: L("Payments received", "Přijaté platby"),
            unit: "money",
            currency: currencyOf,
            points: async (call, from, to) => {
              const rows = db
                .select({ date: billingPayment.date, amount: billingPayment.amount, invoiceId: billingPayment.invoiceId })
                .from(billingPayment)
                .where(and(eq(billingPayment.orgId, orgOf(call)), gte(billingPayment.date, from), lte(billingPayment.date, to)))
                .all();
              const ids = [...new Set(rows.map((r) => r.invoiceId))];
              const seen = new Set(
                ids.length
                  ? (
                      await readable(
                        call,
                        db
                          .select()
                          .from(billingInvoice)
                          .where(and(eq(billingInvoice.orgId, orgOf(call)), inArray(billingInvoice.id, ids)))
                          .all(),
                      )
                    ).map((r) => r.id)
                  : [],
              );
              return rows.filter((r) => seen.has(r.invoiceId)).map((r) => ({ date: r.date, value: r.amount }));
            },
          },
          outstanding: {
            label: L("Outstanding", "Neuhrazeno"),
            unit: "money",
            currency: currencyOf,
            current: async (call) => sum((await counted(call)).filter((i) => i.due > 0).map((i) => i.due)),
          },
          overdue: {
            label: L("Overdue", "Po splatnosti"),
            unit: "money",
            currency: currencyOf,
            current: async (call) => sum((await counted(call)).filter((i) => i.due > 0 && i.dueDate < today(now())).map((i) => i.due)),
          },
        },
        { error: (m) => new OperationError(400, m) },
      );

      ctx.privacy.handle("client", {
        export: (_call, clientId) => {
          const rows = db
            .select()
            .from(billingInvoice)
            .where(eq(billingInvoice.about, `${clientTarget}:${clientId}`))
            .all();
          return rows.length ? { invoices: dtos(rows) } : undefined;
        },
        // Issued invoices are accounting records the law makes the seller keep; only drafts go.
        erase: (_call, clientId) => {
          const about = `${clientTarget}:${clientId}`;
          const removed = db
            .delete(billingInvoice)
            .where(and(eq(billingInvoice.about, about), eq(billingInvoice.status, "draft")))
            .run().changes;
          const kept = db.select().from(billingInvoice).where(eq(billingInvoice.about, about)).all().length;
          return { removed, kept: kept ? [{ count: kept, why: "invoices are accounting records, kept for as long as the law says" }] : [] };
        },
      });
      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select().from(billingInvoice).where(eq(billingInvoice.createdBy, userId)).all().length;
          return n ? { invoicesCreated: n } : undefined;
        },
        erase: (_call, userId) => ({
          anonymized:
            db.update(billingInvoice).set({ createdBy: null }).where(eq(billingInvoice.createdBy, userId)).run().changes +
            db.update(billingPayment).set({ recordedBy: null }).where(eq(billingPayment.recordedBy, userId)).run().changes,
        }),
      });

      return {
        queries: {
          settings: (call) => settingsOf(orgOf(call)),
          vatRates: (call, { date }) => {
            const s = settingsOf(orgOf(call));
            return s.vatPayer ? allowedVatRates(country(s.country), date) : [];
          },
          items: (call, { includeArchived }) =>
            db
              .select()
              .from(billingItem)
              .where(and(eq(billingItem.orgId, orgOf(call)), ...(includeArchived ? [] : [eq(billingItem.archived, false)])))
              .all()
              .sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name))
              .map((r): Item => ({ id: r.id, name: r.name, unit: r.unit, unitPrice: r.unitPrice, vatRate: r.vatRate, archived: r.archived })),
          invoices: async (call, { about, status, overdue, limit }) => {
            if (about && !(await allowed(call, about, "read"))) throw new OperationError(404, "no such record");
            const rows = db
              .select()
              .from(billingInvoice)
              .where(
                and(
                  eq(billingInvoice.orgId, orgOf(call)),
                  ...(about ? [eq(billingInvoice.about, about)] : []),
                  ...(status ? [eq(billingInvoice.status, status)] : overdue ? [eq(billingInvoice.status, "issued")] : []),
                ),
              )
              .orderBy(desc(billingInvoice.issueDate), desc(billingInvoice.id))
              .limit(limit ?? 200)
              .all();
            const list = dtos(await readable(call, rows));
            return overdue ? list.filter((i) => i.due > 0 && i.dueDate < today(now())) : list;
          },
          invoice: async (call, { id }) => {
            const r = await invoiceFor(call, id);
            const payments = db
              .select()
              .from(billingPayment)
              .where(eq(billingPayment.invoiceId, id))
              .all()
              .map((p) => ({ id: p.id, invoiceId: p.invoiceId, amount: p.amount, date: p.date, note: p.note, recordedBy: p.recordedBy }));
            return { invoice: dto(r), payments };
          },
          paymentQr: async (call, { id }) => ({ text: qrText(dto(await invoiceFor(call, id)), orgOf(call)) }),
          logo: (call) => ({ dataUrl: logoUrl(orgOf(call)) }),
          pdf: async (call, { id, language }) => fileOf(await invoiceFor(call, id), language),
          canSend: () => ({ canSend: !!options.send }),
          billed: async (call, { refs }) => {
            const wanted = new Set(refs);
            if (!wanted.size) return [];
            const all = db
              .select()
              .from(billingInvoice)
              .where(and(eq(billingInvoice.orgId, orgOf(call)), ne(billingInvoice.status, "void")))
              .all();
            // An issued credit note takes its invoice's lines back.
            const credited = new Set(all.flatMap((r) => (r.kind === "credit" && r.status !== "draft" && r.creditFor !== null ? [r.creditFor] : [])));
            const live = await readable(
              call,
              all.filter((r) => r.kind === "invoice" && !credited.has(r.id)),
            );
            return live.flatMap((r) =>
              json<LineInput[]>(r.lines, []).flatMap((l) => (l.ref && wanted.has(l.ref) ? [{ ref: l.ref, invoiceId: r.id, number: r.number }] : [])),
            );
          },
          summary: async (call) => {
            const list = dtos(
              await readable(
                call,
                db
                  .select()
                  .from(billingInvoice)
                  .where(and(eq(billingInvoice.orgId, orgOf(call)), ne(billingInvoice.status, "void")))
                  .all(),
              ),
            );
            const open = list.filter((i) => i.due > 0);
            return {
              outstanding: sum(open.map((i) => i.due)),
              overdue: sum(open.filter((i) => i.dueDate < today(now())).map((i) => i.due)),
              drafts: list.filter((i) => i.status === "draft").length,
              currency: settingsOf(orgOf(call)).currency,
            };
          },
          metrics: metrics.catalog,
          measure: metrics.measure,
          lookup: records.lookup,
          context: async (call, { refs = [], language }) => {
            const cs = language === "cs";
            const items: ContextItem[] = [];
            for (const target of new Set(refs)) {
              const r = parseRef(target);
              if (!r || r.type === "invoice" || !(await allowed(call, target, "read"))) continue;
              const list = dtos(
                db
                  .select()
                  .from(billingInvoice)
                  .where(and(eq(billingInvoice.orgId, orgOf(call)), eq(billingInvoice.about, target), ne(billingInvoice.status, "draft")))
                  .orderBy(desc(billingInvoice.issueDate))
                  .limit(10)
                  .all(),
              );
              if (!list.length) continue;
              items.push({
                ref: target,
                title: cs ? "Faktury" : "Invoices",
                facts: { outstanding: sum(list.map((i) => i.due)) },
                text: list
                  .map(
                    (i) =>
                      `${i.number} ${i.issueDate}: ${i.total} ${i.currency}, ${i.status === "paid" ? (cs ? "uhrazeno" : "paid") : i.status === "void" ? (cs ? "storno" : "void") : `${cs ? "zbývá" : "due"} ${i.due} ${cs ? "do" : "by"} ${i.dueDate}`}`,
                  )
                  .join("\n"),
                link: null,
              });
            }
            return items;
          },
          portal: (call, { subject, language }) => {
            const cs = language === "cs";
            return dtos(
              db
                .select()
                .from(billingInvoice)
                .where(and(eq(billingInvoice.orgId, orgOf(call)), eq(billingInvoice.about, subject), inArray(billingInvoice.status, ["issued", "paid"])))
                .orderBy(desc(billingInvoice.issueDate))
                .limit(50)
                .all(),
            ).map((i) => ({
              id: String(i.id),
              section: "invoices",
              sectionLabel: cs ? "Faktury" : "Invoices",
              title: `${i.kind === "credit" ? (cs ? "Dobropis" : "Credit note") : cs ? "Faktura" : "Invoice"} ${i.number}: ${i.total} ${i.currency}`,
              body:
                i.due > 0
                  ? `${cs ? "K úhradě" : "To pay"} ${i.due} ${i.currency} ${cs ? "do" : "by"} ${i.dueDate}${i.seller.iban ? `\nIBAN ${i.seller.iban}${i.reference ? `, ${cs ? "VS" : "reference"} ${i.reference}` : ""}` : ""}`
                  : cs
                    ? "Uhrazeno"
                    : "Paid",
              date: `${i.issueDate}T00:00:00.000Z`,
            }));
          },
          automation: automation.catalog,
          automationDue: automation.due,
        },
        commands: {
          saveSettings: async (call, input) => {
            await mayManage(call);
            const next = { ...settingsOf(orgOf(call)), ...input };
            next.country = next.country.toUpperCase();
            if (!registeredCountries().includes(next.country)) throw new OperationError(400, `no country profile for ${next.country}`);
            if (input.country && !input.currency) next.currency = country(next.country).currency;
            for (const f of [next.numberFormat, next.creditNumberFormat]) {
              const problem = numberFormatProblem(f);
              if (problem) throw new OperationError(400, `number format "${f}": ${problem}`);
            }
            if (next.iban && !isValidIban(next.iban)) throw new OperationError(400, "the IBAN isn't valid");
            db.insert(billingSettings)
              .values({ orgId: orgOf(call), data: JSON.stringify(next) })
              .onConflictDoUpdate({ target: billingSettings.orgId, set: { data: JSON.stringify(next) } })
              .run();
            await changed(call);
            return next;
          },
          setLogo: async (call, { dataUrl }) => {
            await mayManage(call);
            const orgId = orgOf(call);
            if (dataUrl === null) db.delete(billingLogo).where(eq(billingLogo.orgId, orgId)).run();
            else {
              const parts = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
              const data = Buffer.from(parts?.[1] ?? "", "base64");
              // By its first bytes, not by what the browser called it.
              const mimeType = data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
                ? ("image/png" as const)
                : data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
                  ? ("image/jpeg" as const)
                  : null;
              if (!mimeType) throw new OperationError(400, "the logo must be a PNG or JPEG image");
              if (data.length > 300_000) throw new OperationError(400, "the logo is too big (300 kB at most)");
              // A file that only looks like an image would break every invoice after this.
              await checkLogo({ mimeType, data }).catch(() => {
                throw new OperationError(400, "the logo can't be read");
              });
              db.insert(billingLogo).values({ orgId, mimeType, data }).onConflictDoUpdate({ target: billingLogo.orgId, set: { mimeType, data } }).run();
            }
            await changed(call);
            return { dataUrl: logoUrl(orgId) };
          },
          send: async (call, { id, to }) => {
            const r = await invoiceFor(call, id, "write");
            if (!options.send) throw new OperationError(409, "this app can't email invoices");
            if (r.status !== "issued" && r.status !== "paid") throw new OperationError(409, r.status === "draft" ? "issue it before sending it" : "it's void");
            const invoice = dto(r);
            const address = to ?? invoice.customer.email;
            if (!address) throw new OperationError(409, "the customer has no email address");
            await options.send(call, { invoice, to: address, language: languageOf(invoice), file: await fileOf(r) });
            const row = db.update(billingInvoice).set({ sentAt: now(), sentTo: address }).where(eq(billingInvoice.id, id)).returning().get();
            await changed(call);
            return dto(row);
          },
          saveItem: async (call, { id, archived, ...values }) => {
            await mayManage(call);
            const row =
              id === undefined
                ? db
                    .insert(billingItem)
                    .values({ orgId: orgOf(call), ...values, unit: values.unit ?? "", archived: archived ?? false })
                    .returning()
                    .get()
                : db
                    .update(billingItem)
                    .set({ ...values, ...(values.unit === undefined ? {} : { unit: values.unit }), ...(archived === undefined ? {} : { archived }) })
                    .where(and(eq(billingItem.id, id), eq(billingItem.orgId, orgOf(call))))
                    .returning()
                    .get();
            if (!row) throw new OperationError(404, "no such item");
            await changed(call);
            return { id: row.id, name: row.name, unit: row.unit, unitPrice: row.unitPrice, vatRate: row.vatRate, archived: row.archived };
          },
          saveDraft: async (call, input) => {
            const s = settingsOf(orgOf(call));
            const existing = input.id === undefined ? null : await invoiceFor(call, input.id, "write");
            if (existing && existing.status !== "draft") throw new OperationError(409, "an issued invoice doesn't change: make a credit note");
            const about = input.about === undefined ? (existing?.about ?? null) : input.about;
            if (about && about !== existing?.about && !(await allowed(call, about, "write"))) throw new OperationError(404, "no such record");
            let customerData = input.customer ?? (existing ? json<Customer>(existing.customer, { name: "" }) : null);
            if (!input.customer && about && (!existing || about !== existing.about))
              customerData = (await options.customerOf?.(parseRef(about)!, orgOf(call))) ?? customerData;
            if (!customerData?.name) throw new OperationError(400, "the invoice needs a customer");
            const issueDate = input.issueDate ?? existing?.issueDate ?? today(now());
            const values = {
              about,
              customer: JSON.stringify(customerData),
              issueDate,
              taxableDate: input.taxableDate ?? existing?.taxableDate ?? issueDate,
              dueDate: input.dueDate ?? existing?.dueDate ?? plusDays(issueDate, s.dueDays),
              lines: input.lines ? JSON.stringify(input.lines) : (existing?.lines ?? "[]"),
              notes: input.notes ?? existing?.notes ?? "",
            };
            if (values.dueDate < values.issueDate) throw new OperationError(400, "it's due before it's issued");
            const row = existing
              ? db.update(billingInvoice).set(values).where(eq(billingInvoice.id, existing.id)).returning().get()
              : db
                  .insert(billingInvoice)
                  .values({ ...values, orgId: orgOf(call), kind: "invoice", status: "draft", currency: s.currency, createdBy: call.userId, createdAt: now() })
                  .returning()
                  .get();
            await changed(call);
            return dto(row);
          },
          removeDraft: async (call, { id }) => {
            const r = await invoiceFor(call, id, "write");
            if (r.status !== "draft") throw new OperationError(409, "only drafts can be removed");
            db.delete(billingInvoice).where(eq(billingInvoice.id, id)).run();
            await changed(call);
            return { removed: true };
          },
          issue: async (call, { id }) => {
            const r = await invoiceFor(call, id, "write");
            if (r.status !== "draft") throw new OperationError(409, "it's already issued");
            const s = settingsOf(r.orgId);
            const lines = json<LineInput[]>(r.lines, []);
            if (!lines.length) throw new OperationError(400, "the invoice has no lines");
            if (!s.name) throw new OperationError(409, "fill in the seller's details first");
            if (s.vatPayer) {
              const rates = allowedVatRates(country(s.country), r.taxableDate);
              const wrong = lines.find((l) => !rates.includes(l.vatRate));
              if (wrong) throw new OperationError(400, `${wrong.vatRate} % isn't a VAT rate in ${s.country} on ${r.taxableDate} (${rates.join(", ")})`);
            }
            const format = r.kind === "credit" ? s.creditNumberFormat : s.numberFormat;
            const date = { year: Number(r.issueDate.slice(0, 4)), month: Number(r.issueDate.slice(5, 7)) };
            const series = seriesPeriod(format, date);
            const last = db
              .select({ seq: max(billingInvoice.seq) })
              .from(billingInvoice)
              .where(and(eq(billingInvoice.orgId, r.orgId), eq(billingInvoice.kind, r.kind), eq(billingInvoice.series, series)))
              .get()?.seq;
            const seq = (last ?? 0) + 1;
            const row = db
              .update(billingInvoice)
              .set({ status: "issued", number: formatDocumentNumber(format, date, seq), series, seq, seller: JSON.stringify(s), issuedAt: now() })
              .where(eq(billingInvoice.id, r.id))
              .returning()
              .get();
            await ctx.emit(call, "issued", facts(dto(row), row.orgId));
            await changed(call);
            return dto(row);
          },
          recordPayment: async (call, { invoiceId, amount, date, note }) => {
            const r = await invoiceFor(call, invoiceId, "write");
            if (r.status !== "issued") throw new OperationError(409, r.status === "paid" ? "it's paid already" : "only issued invoices take payments");
            db.insert(billingPayment)
              .values({ orgId: r.orgId, invoiceId, amount, date, note: note ?? "", recordedBy: call.userId, createdAt: now() })
              .run();
            const row = await settle(call, r);
            await changed(call);
            return dto(row);
          },
          removePayment: async (call, { id }) => {
            const p = db
              .select()
              .from(billingPayment)
              .where(and(eq(billingPayment.id, id), eq(billingPayment.orgId, orgOf(call))))
              .get();
            if (!p) throw new OperationError(404, "no such payment");
            const r = await invoiceFor(call, p.invoiceId, "write");
            db.delete(billingPayment).where(eq(billingPayment.id, id)).run();
            const row = await settle(call, r);
            await changed(call);
            return dto(row);
          },
          credit: async (call, { invoiceId }) => {
            const r = await invoiceFor(call, invoiceId, "write");
            if (r.kind !== "invoice" || (r.status !== "issued" && r.status !== "paid")) throw new OperationError(409, "only issued invoices can be credited");
            const issueDate = today(now());
            const row = db
              .insert(billingInvoice)
              .values({
                orgId: r.orgId,
                kind: "credit",
                status: "draft",
                about: r.about,
                customer: r.customer,
                issueDate,
                taxableDate: issueDate,
                dueDate: plusDays(issueDate, settingsOf(r.orgId).dueDays),
                currency: r.currency,
                lines: JSON.stringify(json<LineInput[]>(r.lines, []).map((l) => ({ ...l, quantity: -l.quantity }))),
                creditFor: r.id,
                notes: r.number ? `${r.number}` : "",
                createdBy: call.userId,
                createdAt: now(),
              })
              .returning()
              .get();
            await changed(call);
            return dto(row);
          },
          void: async (call, { id }) => {
            await mayManage(call);
            const r = await invoiceFor(call, id, "write");
            if (r.status !== "issued") throw new OperationError(409, "only issued, unpaid invoices can be voided");
            if ((paidOf([r.id]).get(r.id) ?? 0) !== 0) throw new OperationError(409, "something was paid on it: make a credit note");
            const row = db.update(billingInvoice).set({ status: "void" }).where(eq(billingInvoice.id, id)).returning().get();
            await ctx.emit(call, "voided", facts(dto(row), row.orgId));
            await changed(call);
            return dto(row);
          },
          automate: automation.automate,
        },
      };
    },
  });
}
