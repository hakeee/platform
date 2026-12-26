/**
 * The billing web part: invoices (list, one invoice, settings with the
 * price list) and `RecordInvoices` for another module's record page:
 *
 * ```tsx
 * <mod.Component of={billingContract.components.RecordInvoices} about={`client:${id}`} />
 * ```
 */
import { formatDate, formatMoney, languages } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { Link, ModuleRpcError, PersonName, useCan, useNavigate, webModule, type PageProps } from "@hakeee/module-host/web";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  downloadBase64,
  EmptyState,
  Field,
  Input,
  NumberInput,
  QrCode,
  SegmentedControl,
  StatTile,
  Textarea,
  todayIso,
} from "@hakeee/ui";
import { useState, type ReactNode, type SubmitEvent } from "react";
import { billingContract, type Customer, type Invoice, type LineInput, type RecordInvoicesProps, type Settings } from "./contract.js";
import { billingStrings } from "./strings.js";

export { billingStrings } from "./strings.js";

const mod = webModule({ contract: billingContract, strings: billingStrings });
type T = ReturnType<typeof mod.useT>;
const selectClass = "h-10 rounded-md border border-input bg-background px-2 text-sm";

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError && error.status === 403) return t("error.forbidden");
  if (error instanceof ModuleRpcError && (error.status === 409 || error.status === 400))
    return error.message ? `${t("error.conflict")} (${error.message})` : t("error.conflict");
  return t("error.other");
}
function useRun() {
  const t = mod.useT();
  const api = mod.useModule(billingContract);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async <R,>(action: () => Promise<R>): Promise<R | undefined> => {
    setProblem(null);
    try {
      const r = await action();
      await api.invalidateAll();
      return r;
    } catch (error) {
      setProblem(problemText(t, error));
      return undefined;
    }
  };
  const shown: ReactNode = problem && (
    <Alert variant="destructive">
      <AlertDescription>{problem}</AlertDescription>
    </Alert>
  );
  return { run, problem: shown };
}
const isOverdue = (i: Invoice) => i.due > 0 && i.dueDate < todayIso();

function StatusBadge({ invoice }: { invoice: Invoice }) {
  const t = mod.useT();
  if (isOverdue(invoice)) return <Badge variant="destructive">{t("status.overdue")}</Badge>;
  return <Badge variant={invoice.status === "paid" ? "default" : invoice.status === "draft" ? "outline" : "secondary"}>{t(`status.${invoice.status}`)}</Badge>;
}

function InvoiceRows({ invoices }: { invoices: readonly Invoice[] }) {
  const t = mod.useT();
  const language = useLanguage();
  if (!invoices.length) return <p className="text-sm text-muted-foreground">{t("nothing")}</p>;
  return (
    <ul className="divide-y rounded-lg border">
      {invoices.map((i) => (
        <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm">
          <Link to={billingContract.pages.invoice} params={{ id: i.id }} className="font-medium hover:underline">
            {i.number ?? t("status.draft")}
          </Link>
          {i.kind === "credit" && <Badge variant="outline">{t("creditNote")}</Badge>}
          <span>{i.customer.name}</span>
          <span className="text-muted-foreground">{formatDate(i.issueDate, language)}</span>
          <StatusBadge invoice={i} />
          <span className="ml-auto tabular-nums">{formatMoney(i.total, i.currency, language)}</span>
          {i.due > 0 && i.due !== i.total && (
            <span className="tabular-nums text-muted-foreground">
              {t("due")} {formatMoney(i.due, i.currency, language)}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

// --- the invoices page ------------------------------------------------------------------

function InvoicesPage() {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(billingContract);
  const go = useNavigate();
  const [filter, setFilter] = useState<"all" | "draft" | "issued" | "overdue" | "paid">("all");
  const summary = api.queries.summary.useQuery({});
  const invoices = api.queries.invoices.useQuery(filter === "all" ? {} : filter === "overdue" ? { overdue: true } : { status: filter });
  const { run, problem } = useRun();
  const s = summary.data;
  return (
    <main className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <Button
          className="ml-auto"
          size="sm"
          onClick={() =>
            void run(() => api.commands.saveDraft.call({ customer: { name: "—" } })).then((i) => i && go(billingContract.pages.invoice, { id: i.id }))
          }
        >
          {t("newInvoice")}
        </Button>
      </div>
      {problem}
      {s && (
        <div className="grid gap-3 sm:grid-cols-3">
          <StatTile label={t("outstanding")} value={formatMoney(s.outstanding, s.currency, language)} />
          <StatTile label={t("overdue")} value={formatMoney(s.overdue, s.currency, language)} />
          <StatTile label={t("drafts")} value={String(s.drafts)} />
        </div>
      )}
      <SegmentedControl
        aria-label={t("title")}
        value={filter}
        onValueChange={setFilter}
        options={[
          { value: "all", label: t("all") },
          { value: "draft", label: t("status.draft") },
          { value: "issued", label: t("status.issued") },
          { value: "overdue", label: t("status.overdue") },
          { value: "paid", label: t("status.paid") },
        ]}
      />
      {invoices.isSuccess && <InvoiceRows invoices={invoices.data} />}
    </main>
  );
}

// --- one invoice ------------------------------------------------------------------------

function InvoicePage({ params }: PageProps<typeof billingContract.pages.invoice>) {
  const t = mod.useT();
  const api = mod.useModule(billingContract);
  const data = api.queries.invoice.useQuery({ id: params.id });
  if (data.isError) return <p className="text-sm text-muted-foreground">{problemText(t, data.error)}</p>;
  if (!data.data) return null;
  const { invoice } = data.data;
  return (
    <main className="space-y-6">
      <Link to={billingContract.pages.invoices} className="text-sm text-muted-foreground hover:underline print:hidden">
        {t("back")}
      </Link>
      {invoice.status === "draft" ? <DraftEditor key={invoice.id} invoice={invoice} /> : <IssuedInvoice invoice={invoice} payments={data.data.payments} />}
    </main>
  );
}

type Line = LineInput & { unit: string };

/** A draft: customer, dates, lines (typed or from the price list), totals as they'll be; save, issue or delete. */
function DraftEditor({ invoice }: { invoice: Invoice }) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(billingContract);
  const go = useNavigate();
  const items = api.queries.items.useQuery({});
  const [customer, setCustomer] = useState<Customer>(invoice.customer.name === "—" ? { name: "" } : invoice.customer);
  const [dates, setDates] = useState({ issueDate: invoice.issueDate, taxableDate: invoice.taxableDate, dueDate: invoice.dueDate });
  const [lines, setLines] = useState<Line[]>(invoice.lines.map(({ base: _b, ...l }) => l));
  const [notes, setNotes] = useState(invoice.notes);
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const rates = api.queries.vatRates.useQuery({ date: dates.taxableDate });
  const vatPayer = invoice.seller.vatPayer;
  const { run, problem } = useRun();
  const defaultRate = rates.data?.[0] ?? 0;
  const base = lines.reduce((s, l) => s + Math.round(l.quantity * l.unitPrice * 100), 0) / 100;
  const vat = vatPayer ? lines.reduce((s, l) => s + Math.round(Math.round(l.quantity * l.unitPrice * 100) * (l.vatRate / 100)), 0) / 100 : 0;

  const save = () => run(() => api.commands.saveDraft.call({ id: invoice.id, customer, ...dates, lines, notes }));
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const usable = !!customer.name.trim() && lines.every((l) => l.text.trim());

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">{invoice.kind === "credit" ? t("creditNote") : t("invoice")}</h1>
        <StatusBadge invoice={invoice} />
      </header>
      <section className="grid gap-4 md:grid-cols-2" aria-label={t("customer")}>
        <div className="space-y-3">
          <h2 className="font-semibold">{t("customer")}</h2>
          <Field label={t("customerName")}>
            <Input value={customer.name} onChange={(e) => setCustomer({ ...customer, name: e.target.value })} maxLength={200} />
          </Field>
          <Field label={t("address")}>
            <Textarea rows={2} value={customer.address ?? ""} onChange={(e) => setCustomer({ ...customer, address: e.target.value })} maxLength={500} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t("companyId")}>
              <Input value={customer.companyId ?? ""} onChange={(e) => setCustomer({ ...customer, companyId: e.target.value })} maxLength={40} />
            </Field>
            <Field label={t("email")}>
              <Input value={customer.email ?? ""} onChange={(e) => setCustomer({ ...customer, email: e.target.value })} maxLength={320} />
            </Field>
          </div>
          <Field label={t("language")}>
            <select className={selectClass} value={customer.language ?? ""} onChange={(e) => setCustomer({ ...customer, language: e.target.value })}>
              <option value="">–</option>
              {languages(billingStrings.languages).map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="space-y-3">
          <h2 className="font-semibold">&nbsp;</h2>
          <Field label={t("issueDate")}>
            <Input type="date" value={dates.issueDate} onChange={(e) => setDates({ ...dates, issueDate: e.target.value })} />
          </Field>
          {vatPayer && (
            <Field label={t("taxableDate")}>
              <Input type="date" value={dates.taxableDate} onChange={(e) => setDates({ ...dates, taxableDate: e.target.value })} />
            </Field>
          )}
          <Field label={t("dueDate")}>
            <Input type="date" value={dates.dueDate} onChange={(e) => setDates({ ...dates, dueDate: e.target.value })} />
          </Field>
        </div>
      </section>

      <section className="space-y-2" aria-label={t("lines")}>
        <h2 className="font-semibold">{t("lines")}</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-sm">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="py-1 font-normal">{t("text")}</th>
                <th className="w-20 py-1 font-normal">{t("quantity")}</th>
                <th className="w-20 py-1 font-normal">{t("unit")}</th>
                <th className="w-28 py-1 font-normal">{t("unitPrice")}</th>
                {vatPayer && <th className="w-24 py-1 font-normal">{t("vatRate")}</th>}
                <th className="w-28 py-1 text-right font-normal">{t("base")}</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td className="py-1 pr-2">
                    <Input aria-label={`${t("text")} ${i + 1}`} value={l.text} onChange={(e) => set(i, { text: e.target.value })} maxLength={300} />
                  </td>
                  <td className="py-1 pr-2">
                    <NumberInput aria-label={`${t("quantity")} ${i + 1}`} value={l.quantity} onValueChange={(v) => set(i, { quantity: v })} />
                  </td>
                  <td className="py-1 pr-2">
                    <Input aria-label={`${t("unit")} ${i + 1}`} value={l.unit} onChange={(e) => set(i, { unit: e.target.value })} maxLength={20} />
                  </td>
                  <td className="py-1 pr-2">
                    <NumberInput aria-label={`${t("unitPrice")} ${i + 1}`} value={l.unitPrice} onValueChange={(v) => set(i, { unitPrice: v })} />
                  </td>
                  {vatPayer && (
                    <td className="py-1 pr-2">
                      <select
                        aria-label={`${t("vatRate")} ${i + 1}`}
                        className={selectClass}
                        value={l.vatRate}
                        onChange={(e) => set(i, { vatRate: Number(e.target.value) })}
                      >
                        {[...new Set([...(rates.data ?? []), l.vatRate])].map((r) => (
                          <option key={r} value={r}>
                            {r} %
                          </option>
                        ))}
                      </select>
                    </td>
                  )}
                  <td className="py-1 text-right tabular-nums">{formatMoney(Math.round(l.quantity * l.unitPrice * 100) / 100, invoice.currency, language)}</td>
                  <td className="py-1 pl-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2"
                      aria-label={t("removeLine")}
                      onClick={() => setLines(lines.filter((_, j) => j !== i))}
                    >
                      ×
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => setLines([...lines, { text: "", quantity: 1, unit: "", unitPrice: 0, vatRate: defaultRate }])}>
            {t("addLine")}
          </Button>
          {(items.data ?? []).length > 0 && (
            <select
              aria-label={t("fromPriceList")}
              className={selectClass}
              value=""
              onChange={(e) => {
                const item = items.data!.find((x) => x.id === Number(e.target.value));
                if (item)
                  setLines([...lines, { text: item.name, quantity: 1, unit: item.unit, unitPrice: item.unitPrice, vatRate: vatPayer ? item.vatRate : 0 }]);
              }}
            >
              <option value="">{t("fromPriceList")}</option>
              {items.data!.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} · {formatMoney(x.unitPrice, invoice.currency, language)}
                </option>
              ))}
            </select>
          )}
        </div>
        <dl className="ml-auto w-64 space-y-1 text-sm">
          <div className="flex justify-between">
            <dt>{t("base")}</dt>
            <dd className="tabular-nums">{formatMoney(base, invoice.currency, language)}</dd>
          </div>
          {vatPayer && (
            <div className="flex justify-between">
              <dt>{t("vat")}</dt>
              <dd className="tabular-nums">{formatMoney(vat, invoice.currency, language)}</dd>
            </div>
          )}
          <div className="flex justify-between font-semibold">
            <dt>{t("total")}</dt>
            <dd className="tabular-nums">{formatMoney(base + vat, invoice.currency, language)}</dd>
          </div>
        </dl>
      </section>

      <Field label={t("notes")}>
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
      </Field>
      {problem}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={!usable} onClick={() => void save().then((r) => r && setSaved(true))}>
          {t("save")}
        </Button>
        {confirming ? (
          <>
            <span className="text-sm">{t("confirmIssue")}</span>
            <Button
              onClick={async () => {
                if (await save()) await run(() => api.commands.issue.call({ id: invoice.id }));
                setConfirming(false);
              }}
            >
              {t("issue")}
            </Button>
          </>
        ) : (
          <Button disabled={!usable || !lines.length} onClick={() => setConfirming(true)}>
            {t("issue")}
          </Button>
        )}
        <Button
          variant="ghost"
          className="ml-auto"
          onClick={() => void run(() => api.commands.removeDraft.call({ id: invoice.id })).then((r) => r && go(billingContract.pages.invoices))}
        >
          {t("removeDraft")}
        </Button>
        {saved && (
          <span className="text-sm text-muted-foreground" role="status">
            {t("saved")}
          </span>
        )}
      </div>
    </div>
  );
}

/** An issued invoice as it prints, with what's due, the payment QR, payments, a credit note and voiding. */
function IssuedInvoice({
  invoice: i,
  payments,
}: {
  invoice: Invoice;
  payments: { id: number; amount: number; date: string; note: string; recordedBy: number | null }[];
}) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(billingContract);
  const go = useNavigate();
  const manager = useCan("billing:manage");
  const logo = api.queries.logo.useQuery({}).data?.dataUrl;
  const canSend = api.queries.canSend.useQuery({}).data?.canSend ?? false;
  const [to, setTo] = useState<string | null>(null);
  const qr = api.queries.paymentQr.useQuery({ id: i.id }, { enabled: i.due > 0 });
  const [payment, setPayment] = useState({ amount: i.due, date: todayIso(), note: "" });
  const [confirmVoid, setConfirmVoid] = useState(false);
  const { run, problem } = useRun();
  const money = (n: number) => formatMoney(n, i.currency, language);
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    void run(() =>
      api.commands.recordPayment.call({ invoiceId: i.id, amount: payment.amount, date: payment.date, ...(payment.note ? { note: payment.note } : {}) }),
    );
  };
  return (
    <div className="space-y-6">
      <article className="space-y-6 rounded-lg border bg-card p-6 print:border-0 print:p-0" aria-label={i.number ?? ""}>
        {logo && <img src={logo} alt={i.seller.name} className="max-h-16 max-w-52 object-contain" />}
        <header className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-2xl font-semibold">
            {i.kind === "credit" ? t("creditNote") : t("invoice")} {i.number}
          </h1>
          <StatusBadge invoice={i} />
        </header>
        <div className="grid gap-6 text-sm sm:grid-cols-2">
          <div>
            <p className="text-xs uppercase text-muted-foreground">{t("seller")}</p>
            <p className="font-medium">{i.seller.name}</p>
            <p className="whitespace-pre-line">{i.seller.address}</p>
            {i.seller.companyId && (
              <p>
                {t("companyId")} {i.seller.companyId}
              </p>
            )}
            {i.seller.vatId && (
              <p>
                {t("vatId")} {i.seller.vatId}
              </p>
            )}
            {!i.seller.vatPayer && <p>{t("noVatPayer")}</p>}
          </div>
          <div>
            <p className="text-xs uppercase text-muted-foreground">{t("customer")}</p>
            <p className="font-medium">{i.customer.name}</p>
            {i.customer.address && <p className="whitespace-pre-line">{i.customer.address}</p>}
            {i.customer.companyId && (
              <p>
                {t("companyId")} {i.customer.companyId}
              </p>
            )}
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-muted-foreground">{t("issueDate")}</dt>
            <dd>{formatDate(i.issueDate, language)}</dd>
          </div>
          {i.seller.vatPayer && (
            <div>
              <dt className="text-muted-foreground">{t("taxableDate")}</dt>
              <dd>{formatDate(i.taxableDate, language)}</dd>
            </div>
          )}
          <div>
            <dt className="text-muted-foreground">{t("dueDate")}</dt>
            <dd>{formatDate(i.dueDate, language)}</dd>
          </div>
          {i.reference && (
            <div>
              <dt className="text-muted-foreground">{t("reference")}</dt>
              <dd className="tabular-nums">{i.reference}</dd>
            </div>
          )}
        </dl>
        <table className="w-full text-sm">
          <thead className="border-b text-left text-muted-foreground">
            <tr>
              <th className="py-1 font-normal">{t("text")}</th>
              <th className="py-1 text-right font-normal">{t("quantity")}</th>
              <th className="py-1 text-right font-normal">{t("unitPrice")}</th>
              {i.seller.vatPayer && <th className="py-1 text-right font-normal">{t("vatRate")}</th>}
              <th className="py-1 text-right font-normal">{t("base")}</th>
            </tr>
          </thead>
          <tbody>
            {i.lines.map((l, n) => (
              <tr key={n} className="border-b border-border/50">
                <td className="py-1">{l.text}</td>
                <td className="py-1 text-right tabular-nums">
                  {l.quantity} {l.unit}
                </td>
                <td className="py-1 text-right tabular-nums">{money(l.unitPrice)}</td>
                {i.seller.vatPayer && <td className="py-1 text-right tabular-nums">{l.vatRate} %</td>}
                <td className="py-1 text-right tabular-nums">{money(l.base)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-start justify-between gap-6">
          {qr.data?.text ? (
            <figure className="space-y-1">
              <QrCode text={qr.data.text} size={140} label={t("payByQr")} />
              <figcaption className="text-xs text-muted-foreground">{t("payByQr")}</figcaption>
            </figure>
          ) : (
            <span />
          )}
          <dl className="w-64 space-y-1 text-sm">
            {i.byRate.map((r) => (
              <div key={r.rate} className="flex justify-between text-muted-foreground">
                <dt>
                  {t("vat")} {r.rate} % ({money(r.base)})
                </dt>
                <dd className="tabular-nums">{money(r.vat)}</dd>
              </div>
            ))}
            <div className="flex justify-between font-semibold">
              <dt>{t("total")}</dt>
              <dd className="tabular-nums">{money(i.total)}</dd>
            </div>
            {i.paid !== 0 && (
              <div className="flex justify-between">
                <dt>{t("paid")}</dt>
                <dd className="tabular-nums">{money(i.paid)}</dd>
              </div>
            )}
            {i.due !== 0 && (
              <div className="flex justify-between font-semibold">
                <dt>{t("due")}</dt>
                <dd className="tabular-nums">{money(i.due)}</dd>
              </div>
            )}
          </dl>
        </div>
        {i.notes && <p className="whitespace-pre-wrap text-sm">{i.notes}</p>}
        {i.seller.footer && <p className="text-xs text-muted-foreground">{i.seller.footer}</p>}
      </article>

      <div className="flex flex-wrap gap-2 print:hidden">
        {canSend && i.status !== "void" && (
          <Button onClick={() => setTo(to === null ? (i.customer.email ?? "") : null)} aria-expanded={to !== null}>
            {t("send")}
          </Button>
        )}
        <Button variant="secondary" onClick={() => void run(async () => downloadBase64(await api.queries.pdf.fetch({ id: i.id })))}>
          {t("download")}
        </Button>
        <Button variant="secondary" onClick={() => window.print()}>
          {t("print")}
        </Button>
        {i.kind === "invoice" && i.status !== "void" && (
          <Button
            variant="secondary"
            onClick={() => void run(() => api.commands.credit.call({ invoiceId: i.id })).then((c) => c && go(billingContract.pages.invoice, { id: c.id }))}
          >
            {t("credit")}
          </Button>
        )}
        {manager &&
          i.status === "issued" &&
          i.paid === 0 &&
          (confirmVoid ? (
            <>
              <span className="self-center text-sm">{t("confirmVoid")}</span>
              <Button variant="destructive" onClick={() => void run(() => api.commands.void.call({ id: i.id }))}>
                {t("voidIt")}
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => setConfirmVoid(true)}>
              {t("voidIt")}
            </Button>
          ))}
      </div>

      {to !== null && (
        <form
          className="flex flex-wrap items-end gap-2 print:hidden"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => api.commands.send.call({ id: i.id, to })).then((r) => r && setTo(null));
          }}
        >
          <Field label={t("sendTo")}>
            <Input type="email" required value={to} onChange={(e) => setTo(e.target.value)} maxLength={320} className="w-72" autoFocus />
          </Field>
          <Button type="submit">{t("send")}</Button>
        </form>
      )}
      {i.sentAt && (
        <p className="text-sm text-muted-foreground print:hidden">{t("sentOn", { date: formatDate(i.sentAt.slice(0, 10), language), to: i.sentTo ?? "" })}</p>
      )}

      <section className="space-y-3 print:hidden" aria-label={t("payments")}>
        <h2 className="text-lg font-semibold">{t("payments")}</h2>
        {payments.length ? (
          <ul className="divide-y rounded-lg border text-sm">
            {payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 p-2">
                <span>{formatDate(p.date, language)}</span>
                <span className="tabular-nums">{money(p.amount)}</span>
                {p.note && <span className="text-muted-foreground">{p.note}</span>}
                {p.recordedBy !== null && <PersonName id={p.recordedBy} className="text-muted-foreground" />}
                <Button size="sm" variant="ghost" className="ml-auto h-7 px-2" onClick={() => void run(() => api.commands.removePayment.call({ id: p.id }))}>
                  {t("removePayment")}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t("noPayments")}</p>
        )}
        {i.status === "issued" && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={submit} aria-label={t("recordPayment")}>
            <Field label={t("amount")}>
              <NumberInput value={payment.amount} onValueChange={(v) => setPayment({ ...payment, amount: v })} />
            </Field>
            <Field label={t("date")}>
              <Input type="date" value={payment.date} onChange={(e) => setPayment({ ...payment, date: e.target.value })} />
            </Field>
            <Field label={t("paymentNote")}>
              <Input value={payment.note} onChange={(e) => setPayment({ ...payment, note: e.target.value })} maxLength={200} />
            </Field>
            <Button type="submit" disabled={!payment.amount}>
              {t("recordPayment")}
            </Button>
          </form>
        )}
      </section>
      {problem}
    </div>
  );
}

// --- settings ---------------------------------------------------------------------------

function SettingsPage() {
  const t = mod.useT();
  const api = mod.useModule(billingContract);
  const settings = api.queries.settings.useQuery({});
  return (
    <main className="space-y-8">
      <h1 className="text-2xl font-semibold">{t("settings.title")}</h1>
      {settings.data && <SettingsForm key={JSON.stringify(settings.data)} settings={settings.data} />}
      <LogoForm />
      <PriceList />
    </main>
  );
}

function SettingsForm({ settings }: { settings: Settings }) {
  const t = mod.useT();
  const api = mod.useModule(billingContract);
  const may = useCan("billing:manage");
  const [form, setForm] = useState(settings);
  const [saved, setSaved] = useState(false);
  const { run, problem } = useRun();
  const text = (key: keyof Settings, label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      <Input value={String(form[key])} disabled={!may} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </Field>
  );
  return (
    <form
      className="max-w-2xl space-y-4"
      aria-label={t("settings.seller")}
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => api.commands.saveSettings.call(form)).then((r) => r && setSaved(true));
      }}
    >
      <h2 className="text-lg font-semibold">{t("settings.seller")}</h2>
      {!may && <p className="text-sm text-muted-foreground">{t("settings.readOnly")}</p>}
      {text("name", t("customerName"))}
      <Field label={t("address")}>
        <Textarea rows={2} value={form.address} disabled={!may} onChange={(e) => setForm({ ...form, address: e.target.value })} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        {text("companyId", t("companyId"))}
        {text("vatId", t("vatId"))}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={form.vatPayer} disabled={!may} onCheckedChange={(v) => setForm({ ...form, vatPayer: v === true })} />
        {t("settings.vatPayer")}
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t("settings.country")}>
          <select className={selectClass} value={form.country} disabled={!may} onChange={(e) => setForm({ ...form, country: e.target.value })}>
            {["CZ", "SK", "SE"].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </Field>
        {text("currency", t("settings.currency"))}
        <Field label={t("settings.dueDays")}>
          <NumberInput value={form.dueDays} disabled={!may} min={0} max={365} onValueChange={(v) => setForm({ ...form, dueDays: v })} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {text("iban", t("settings.bank"))}
        {text("bic", t("settings.bic"))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {text("numberFormat", t("settings.numbering"), t("settings.numberingHint"))}
        {text("creditNumberFormat", t("settings.creditNumbering"))}
      </div>
      {text("footer", t("settings.footer"))}
      {problem}
      {may && (
        <div className="flex items-center gap-3">
          <Button type="submit">{t("save")}</Button>
          {saved && (
            <span className="text-sm text-muted-foreground" role="status">
              {t("saved")}
            </span>
          )}
        </div>
      )}
    </form>
  );
}

/** The logo on every invoice. */
function LogoForm() {
  const t = mod.useT();
  const api = mod.useModule(billingContract);
  const may = useCan("billing:manage");
  const logo = api.queries.logo.useQuery({}).data?.dataUrl ?? null;
  const [tooBig, setTooBig] = useState(false);
  const { run, problem } = useRun();
  const pick = async (file: File | undefined) => {
    setTooBig(!!file && file.size > 300_000);
    if (!file || file.size > 300_000) return;
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error ?? new Error("unreadable"));
      reader.readAsDataURL(file);
    });
    await run(() => api.commands.setLogo.call({ dataUrl }));
  };
  if (!may && !logo) return null;
  return (
    <section className="max-w-2xl space-y-3" aria-label={t("logo.title")}>
      <h2 className="text-lg font-semibold">{t("logo.title")}</h2>
      <p className="text-sm text-muted-foreground">{t("logo.hint")}</p>
      {logo && <img src={logo} alt={t("logo.title")} className="max-h-20 max-w-64 rounded border bg-white object-contain p-2" />}
      {may && (
        <div className="flex flex-wrap items-center gap-3">
          <Input
            type="file"
            accept="image/png,image/jpeg"
            aria-label={t("logo.pick")}
            className="w-72"
            onChange={(e) => {
              void pick(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {logo && (
            <Button variant="ghost" onClick={() => void run(() => api.commands.setLogo.call({ dataUrl: null }))}>
              {t("logo.remove")}
            </Button>
          )}
        </div>
      )}
      {tooBig && <p className="text-sm text-destructive">{t("logo.tooBig")}</p>}
      {problem}
    </section>
  );
}

function PriceList() {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(billingContract);
  const may = useCan("billing:manage");
  const items = api.queries.items.useQuery({ includeArchived: true });
  const settings = api.queries.settings.useQuery({});
  const [draft, setDraft] = useState({ name: "", unit: "", unitPrice: 0, vatRate: 21 });
  const { run, problem } = useRun();
  const currency = settings.data?.currency ?? "CZK";
  return (
    <section className="max-w-2xl space-y-3" aria-label={t("items.title")}>
      <h2 className="text-lg font-semibold">{t("items.title")}</h2>
      {items.isSuccess && !items.data.length && <EmptyState title={t("items.none")} />}
      <ul className="divide-y rounded-lg border text-sm">
        {(items.data ?? []).map((x) => (
          <li key={x.id} className="flex flex-wrap items-center gap-3 p-2">
            <span className={x.archived ? "text-muted-foreground line-through" : "font-medium"}>{x.name}</span>
            <span className="tabular-nums">
              {formatMoney(x.unitPrice, currency, language)}
              {x.unit && ` / ${x.unit}`}
            </span>
            {settings.data?.vatPayer && <span className="text-muted-foreground">{x.vatRate} %</span>}
            {may && (
              <label className="ml-auto flex items-center gap-1 text-xs">
                <Checkbox checked={x.archived} onCheckedChange={(v) => void run(() => api.commands.saveItem.call({ ...x, archived: v === true }))} />
                {t("items.archived")}
              </label>
            )}
          </li>
        ))}
      </ul>
      {may && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => api.commands.saveItem.call(draft)).then((r) => r && setDraft({ ...draft, name: "", unitPrice: 0 }));
          }}
        >
          <Field label={t("items.name")}>
            <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={200} />
          </Field>
          <Field label={t("unit")}>
            <Input className="w-20" value={draft.unit} onChange={(e) => setDraft({ ...draft, unit: e.target.value })} maxLength={20} />
          </Field>
          <Field label={t("unitPrice")}>
            <NumberInput value={draft.unitPrice} min={0} onValueChange={(v) => setDraft({ ...draft, unitPrice: v })} />
          </Field>
          <Field label={t("vatRate")}>
            <NumberInput value={draft.vatRate} min={0} max={100} onValueChange={(v) => setDraft({ ...draft, vatRate: v })} />
          </Field>
          <Button type="submit" disabled={!draft.name.trim()}>
            {t("items.add")}
          </Button>
        </form>
      )}
      {problem}
    </section>
  );
}

// --- on a record's page -----------------------------------------------------------------

/** A record's invoices with what's due, and a new draft for it (the customer from the app). */
export function RecordInvoices({ about, title }: RecordInvoicesProps) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(billingContract);
  const go = useNavigate();
  const invoices = api.queries.invoices.useQuery({ about });
  const { run, problem } = useRun();
  const list = invoices.data ?? [];
  const due = list.reduce((s, i) => s + Math.round(i.due * 100), 0) / 100;
  return (
    <section className="space-y-3" aria-label={title ?? t("title")}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">{title ?? t("title")}</h2>
        {due > 0 && (
          <Badge variant={list.some(isOverdue) ? "destructive" : "secondary"}>
            {t("due")} {formatMoney(due, list[0]!.currency, language)}
          </Badge>
        )}
        <Button
          size="sm"
          variant="secondary"
          className="ml-auto"
          onClick={() => void run(() => api.commands.saveDraft.call({ about })).then((i) => i && go(billingContract.pages.invoice, { id: i.id }))}
        >
          {t("newInvoice")}
        </Button>
      </div>
      {problem}
      {invoices.isSuccess && <InvoiceRows invoices={list} />}
    </section>
  );
}

/** The billing web module: invoices, one invoice, settings, nav entries and `RecordInvoices`. */
export const billingWeb = mod.define({
  pages: { invoices: InvoicesPage, invoice: InvoicePage, settings: SettingsPage },
  components: { RecordInvoices },
  nav: [
    { label: (t) => t("nav"), to: billingContract.pages.invoices, order: 50 },
    { label: (t) => t("nav.settings"), to: billingContract.pages.settings, order: 51 },
  ],
});
export default billingWeb;
