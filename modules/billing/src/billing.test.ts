import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { billingContract } from "./contract.js";
import { createBillingServer } from "./server.js";

// User 1 manages billing; user 4 may not see client 5.
const authorize = async (caller: { userId: number }, action: string) => action !== "billing:manage" || caller.userId === 1;
const events: string[] = [];
const listener = defineServerModule({
  id: "listener",
  requires: [billingContract],
  setup: (ctx) => {
    for (const e of ["issued", "paid", "voided"] as const) ctx.on(billingContract, e, (_c, p) => void events.push(`${e} ${p.number}`));
  },
});
// biome-ignore lint: any contract
let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

const CUSTOMERS: Record<string, { name: string; email: string; address: string }> = {
  "4": { name: "Anna Malá", email: "anna@example.com", address: "Dlouhá 1, Praha" },
  "5": { name: "Eva Nová", email: "eva@example.com", address: "Krátká 2, Brno" },
};

function setup(at = Date.UTC(2026, 11, 1, 9)) {
  events.length = 0;
  let clock = at;
  const t = createTestHost(
    [
      createBillingServer({
        now: () => clock,
        access: { client: (call, ref) => ref.id in CUSTOMERS && !(call.userId === 4 && ref.id === "5") },
        customerOf: (ref) => CUSTOMERS[ref.id] ?? null,
      }),
      listener,
      coordinator,
    ],
    { authorize: authorize as never },
  );
  const billing = t.host.client(billingContract);
  const seller = () =>
    billing.commands.saveSettings(t.as(1, 1), {
      name: "Studio Praha s.r.o.",
      address: "Hlavní 5, Praha",
      companyId: "27074358",
      vatPayer: true,
      country: "CZ",
      iban: "CZ6508000000192000145399",
    });
  return { ...t, billing, seller, tick: (days: number) => (clock += days * 86_400_000) };
}
const lesson = { text: "Private lesson", quantity: 2, unit: "h", unitPrice: 600, vatRate: 21 };

describe("billing", () => {
  it("keeps the seller's details per org, for managers, checked", async () => {
    const { billing, as, seller } = setup();
    expect(await billing.queries.settings(as(3, 1), {})).toMatchObject({ country: "CZ", currency: "CZK", numberFormat: "FV{YYYY}{NNNN}", vatPayer: false });
    await expect(billing.commands.saveSettings(as(3, 1), { name: "x" })).rejects.toThrow(/billing:manage/);
    await expect(billing.commands.saveSettings(as(1, 1), { numberFormat: "FV{YYYY}" })).rejects.toThrow(/exactly one/);
    await expect(billing.commands.saveSettings(as(1, 1), { iban: "CZ00" })).rejects.toThrow(/IBAN/);
    expect((await billing.commands.saveSettings(as(1, 1), { country: "se" })).currency).toBe("SEK");
    await seller();
    expect((await billing.queries.settings(as(3, 2), {})).name).toBe("");
    expect(await billing.queries.vatRates(as(3, 1), { date: "2023-06-01" })).toEqual([21, 15, 10, 0]);
    expect(await billing.queries.vatRates(as(3, 1), { date: "2026-12-01" })).toEqual([21, 12, 0]);
  });

  it("drafts for a record with the app's customer, issues with a number per series, takes payments until paid", async () => {
    const { billing, as, seller } = setup();
    await seller();
    const draft = await billing.commands.saveDraft(as(3, 1), {
      about: "client:4",
      lines: [lesson, { text: "Book", quantity: 1, unitPrice: 300, vatRate: 12 }],
    });
    expect(draft).toMatchObject({
      status: "draft",
      number: null,
      customer: { name: "Anna Malá" },
      issueDate: "2026-12-01",
      dueDate: "2026-12-15",
      currency: "CZK",
    });
    expect([draft.base, draft.vat, draft.total, draft.due]).toEqual([1500, 288, 1788, 0]);
    expect(draft.byRate).toEqual([
      { rate: 21, base: 1200, vat: 252 },
      { rate: 12, base: 300, vat: 36 },
    ]);

    await expect(
      billing.commands.saveDraft(as(3, 1), { id: draft.id, lines: [{ ...lesson, vatRate: 15 }] }).then((d) => billing.commands.issue(as(3, 1), { id: d.id })),
    ).rejects.toThrow(/15 % isn't a VAT rate in CZ on 2026-12-01/);
    await billing.commands.saveDraft(as(3, 1), { id: draft.id, lines: [lesson] });
    const issued = await billing.commands.issue(as(3, 1), { id: draft.id });
    expect(issued).toMatchObject({
      status: "issued",
      number: "FV20260001",
      reference: "20260001",
      total: 1452,
      due: 1452,
      seller: { name: "Studio Praha s.r.o." },
    });
    await expect(billing.commands.saveDraft(as(3, 1), { id: draft.id, notes: "x" })).rejects.toThrow(/doesn't change/);
    const second = await billing.commands.saveDraft(as(3, 1), { customer: { name: "Walk-in" }, lines: [lesson] });
    expect((await billing.commands.issue(as(3, 1), { id: second.id })).number).toBe("FV20260002");

    // The seller's later changes don't touch issued invoices.
    await billing.commands.saveSettings(as(1, 1), { name: "Renamed" });
    expect((await billing.queries.invoice(as(3, 1), { id: issued.id })).invoice.seller.name).toBe("Studio Praha s.r.o.");

    expect((await billing.commands.recordPayment(as(3, 1), { invoiceId: issued.id, amount: 1000, date: "2026-12-03" })).due).toBe(452);
    const paid = await billing.commands.recordPayment(as(3, 1), { invoiceId: issued.id, amount: 452, date: "2026-12-04" });
    expect([paid.status, paid.due, paid.paid]).toEqual(["paid", 0, 1452]);
    await expect(billing.commands.recordPayment(as(3, 1), { invoiceId: issued.id, amount: 1, date: "2026-12-04" })).rejects.toThrow(/paid already/);
    // Someone who pays a little too much has paid all the same.
    const other = await billing.commands.issue(as(3, 1), { id: (await billing.commands.saveDraft(as(3, 1), { about: "client:4", lines: [lesson] })).id });
    const over = await billing.commands.recordPayment(as(3, 1), { invoiceId: other.id, amount: other.total + 1, date: "2026-12-05" });
    expect([over.status, over.due]).toEqual(["paid", 0]);
    const { payments } = await billing.queries.invoice(as(3, 1), { id: issued.id });
    expect((await billing.commands.removePayment(as(3, 1), { id: payments[1]!.id })).status).toBe("issued");
    expect(events).toEqual(["issued FV20260001", "issued FV20260002", "paid FV20260001", "issued FV20260003", "paid FV20260003"]);
  });

  it("corrects with a credit note, voids unpaid invoices, and gives the payment QR for what's due", async () => {
    const { billing, as, seller } = setup();
    await seller();
    const a = await billing.commands.issue(as(3, 1), { id: (await billing.commands.saveDraft(as(3, 1), { about: "client:4", lines: [lesson] })).id });
    const qr = (await billing.queries.paymentQr(as(3, 1), { id: a.id })).text!;
    expect(qr).toContain("SPD*1.0*ACC:CZ6508000000192000145399");
    expect(qr).toContain("AM:1452.00");
    expect(qr).toContain("X-VS:20260001");

    const credit = await billing.commands.credit(as(3, 1), { invoiceId: a.id });
    expect(credit).toMatchObject({ kind: "credit", status: "draft", creditFor: a.id, total: -1452, customer: { name: "Anna Malá" } });
    expect((await billing.commands.issue(as(3, 1), { id: credit.id })).number).toBe("DB20260001");

    const b = await billing.commands.issue(as(3, 1), { id: (await billing.commands.saveDraft(as(3, 1), { about: "client:4", lines: [lesson] })).id });
    await expect(billing.commands.void(as(3, 1), { id: b.id })).rejects.toThrow(/billing:manage/);
    await billing.commands.recordPayment(as(3, 1), { invoiceId: b.id, amount: 100, date: "2026-12-02" });
    await expect(billing.commands.void(as(1, 1), { id: b.id })).rejects.toThrow(/credit note/);
    const c = await billing.commands.issue(as(3, 1), { id: (await billing.commands.saveDraft(as(3, 1), { about: "client:4", lines: [lesson] })).id });
    expect((await billing.commands.void(as(1, 1), { id: c.id })).status).toBe("void");
    expect((await billing.queries.paymentQr(as(3, 1), { id: c.id })).text).toBeNull();
  });

  it("knows what's outstanding and overdue, and tells rules about due dates", async () => {
    const { billing, as, seller, tick } = setup();
    await seller();
    const a = await billing.commands.issue(as(3, 1), { id: (await billing.commands.saveDraft(as(3, 1), { about: "client:4", lines: [lesson] })).id });
    await billing.commands.saveDraft(as(3, 1), { about: "client:4", lines: [lesson] });
    expect(await billing.queries.summary(as(3, 1), {})).toEqual({ outstanding: 1452, overdue: 0, drafts: 1, currency: "CZK" });
    tick(20);
    expect(await billing.queries.summary(as(3, 1), {})).toMatchObject({ overdue: 1452 });
    expect((await billing.queries.invoices(as(3, 1), { overdue: true })).map((i) => i.id)).toEqual([a.id]);
    expect(await billing.queries.automationDue(as(1, 1), { trigger: "due", dates: ["2026-12-15"] })).toMatchObject([
      { invoiceId: a.id, number: "FV20260001", due: 1452, email: "anna@example.com", date: "2026-12-15" },
    ]);
  });

  it("shows invoices only about records the caller may see", async () => {
    const { billing, as, seller } = setup();
    await seller();
    const eva = await billing.commands.saveDraft(as(3, 1), { about: "client:5", lines: [lesson] });
    await expect(billing.commands.saveDraft(as(4, 1), { about: "client:5", lines: [lesson] })).rejects.toThrow(/no such record/);
    await expect(billing.queries.invoice(as(4, 1), { id: eva.id })).rejects.toThrow(/no such invoice/);
    expect(await billing.queries.invoices(as(4, 1), {})).toEqual([]);
    expect(await billing.queries.invoices(as(3, 2), {})).toEqual([]);
  });
});

describe("billing as a source", () => {
  it("drafts and issues from rules, tells the portal and the assistant, keeps issued invoices on erasure", async () => {
    const { billing, as, seller } = setup();
    await seller();
    const { result } = await billing.commands.automate(as(1, 1), {
      action: "draft",
      params: { about: "client:4", text: "Agility course", amount: 4000 },
      payload: {},
      language: "en",
      ruleId: 1,
    });
    const draft = (await billing.queries.invoice(as(1, 1), { id: result!.invoiceId as number })).invoice;
    expect(draft.lines).toMatchObject([{ text: "Agility course", quantity: 1, unitPrice: 4000, vatRate: 21 }]);
    expect(
      (await billing.commands.automate(as(1, 1), { action: "issue", params: { invoice: `invoice:${draft.id}` }, payload: {}, language: "en", ruleId: 1 }))
        .result,
    ).toEqual({
      number: "FV20260001",
    });

    const [item] = await billing.queries.portal(as(1, 1), { subject: "client:4", language: "cs" });
    expect(item).toMatchObject({ section: "invoices", title: "Faktura FV20260001: 4840 CZK" });
    expect(item!.body).toBe("K úhradě 4840 CZK do 2026-12-15\nIBAN CZ6508000000192000145399, VS 20260001");
    const [context] = await billing.queries.context(as(3, 1), { refs: ["client:4"], language: "en" });
    expect(context).toMatchObject({ facts: { outstanding: 4840 }, text: "FV20260001 2026-12-01: 4840 CZK, due 4840 by 2026-12-15" });
    expect(await billing.queries.lookup(as(3, 1), { query: "anna" })).toEqual([
      { ref: `invoice:${draft.id}`, typeLabel: "Invoice", label: "FV20260001", hint: "Anna Malá · 4840 CZK" },
    ]);

    await billing.commands.saveDraft(as(3, 1), { about: "client:4", lines: [lesson] });
    expect(await privacy!.run("erase", as(1), "client", 4)).toEqual([
      { module: "billing", result: { removed: 1, kept: [{ count: 1, why: expect.stringContaining("accounting") }] } },
    ]);
  });
});

describe("billing metrics", () => {
  it("totals what was invoiced and received, and what's outstanding", async () => {
    const { billing, as, seller, tick } = setup();
    await seller();
    const a = await billing.commands.issue(as(3, 1), { id: (await billing.commands.saveDraft(as(3, 1), { about: "client:4", lines: [lesson] })).id });
    await billing.commands.issue(as(3, 1), { id: (await billing.commands.saveDraft(as(3, 1), { about: "client:5", lines: [lesson] })).id });
    await billing.commands.saveDraft(as(3, 1), { about: "client:4", lines: [lesson] });
    await billing.commands.recordPayment(as(3, 1), { invoiceId: a.id, amount: 1000, date: "2026-12-02" });
    expect((await billing.queries.metrics(as(3, 1), { language: "en" })).map((m) => [m.key, m.kind])).toEqual([
      ["invoiced", "period"],
      ["received", "period"],
      ["outstanding", "current"],
      ["overdue", "current"],
    ]);
    const week = { from: "2026-11-30", to: "2026-12-06" };
    expect(await billing.queries.measure(as(3, 1), { metric: "invoiced", ...week, by: "week" })).toEqual({
      total: 2904,
      series: [{ key: "2026-11-30", value: 2904 }],
      currency: "CZK",
    });
    // User 4 doesn't see client 5's invoice.
    expect((await billing.queries.measure(as(4, 1), { metric: "invoiced", ...week })).total).toBe(1452);
    expect((await billing.queries.measure(as(3, 1), { metric: "received", ...week })).total).toBe(1000);
    expect((await billing.queries.measure(as(3, 1), { metric: "outstanding", ...week })).total).toBe(1904);
    tick(20);
    expect((await billing.queries.measure(as(3, 1), { metric: "overdue", ...week })).total).toBe(1904);
    await expect(billing.queries.measure(as(3, 1), { metric: "nope", ...week })).rejects.toThrow(/no metric/);
  });

  it("keeps a logo per org, writes invoices as PDFs with it, and emails them through the app", async () => {
    const mails: { to: string; language: string; filename: string }[] = [];
    const t = createTestHost(
      [
        createBillingServer({
          access: { client: () => true },
          customerOf: () => ({ name: "Žofie Dvořáčková", email: "zofie@example.com", language: "cs" }),
          send: (_call, m) => void mails.push({ to: m.to, language: m.language, filename: m.file.filename }),
        }),
      ],
      { authorize: authorize as never },
    );
    const billing = t.host.client(billingContract);
    await billing.commands.saveSettings(t.as(1, 1), { name: "Studio Praha s.r.o.", iban: "CZ6508000000192000145399", footer: "Zapsáno v OR" });
    // A 1x1 PNG.
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    await expect(billing.commands.setLogo(t.as(3, 1), { dataUrl: png })).rejects.toThrow(/billing:manage/);
    await expect(billing.commands.setLogo(t.as(1, 1), { dataUrl: `data:image/png;base64,${btoa("<svg onload=alert(1)>")}` })).rejects.toThrow(/PNG or JPEG/);
    // It says PNG and starts like one, but isn't.
    const broken = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(40)]).toString("base64");
    await expect(billing.commands.setLogo(t.as(1, 1), { dataUrl: `data:image/png;base64,${broken}` })).rejects.toThrow(/can't be read/);
    expect((await billing.commands.setLogo(t.as(1, 1), { dataUrl: png })).dataUrl).toBe(png);
    expect((await billing.queries.logo(t.as(1, 2), {})).dataUrl).toBeNull();

    const draft = await billing.commands.saveDraft(t.as(1, 1), { about: "client:4", lines: [{ ...lesson, vatRate: 0, ref: "entry:12" }] });
    const pdf = await billing.queries.pdf(t.as(1, 1), { id: draft.id });
    expect(pdf.filename).toBe(`draft-${draft.id}.pdf`);
    expect(Buffer.from(pdf.base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    await expect(billing.commands.send(t.as(1, 1), { id: draft.id })).rejects.toThrow(/issue it/);
    const issued = await billing.commands.issue(t.as(1, 1), { id: draft.id });
    expect(await billing.commands.send(t.as(1, 1), { id: draft.id })).toMatchObject({ sentTo: "zofie@example.com" });
    await billing.commands.send(t.as(1, 1), { id: draft.id, to: "other@example.com" });
    expect(mails).toEqual([
      { to: "zofie@example.com", language: "cs", filename: `${issued.number}.pdf` },
      { to: "other@example.com", language: "cs", filename: `${issued.number}.pdf` },
    ]);
    expect((await billing.commands.setLogo(t.as(1, 1), { dataUrl: null })).dataUrl).toBeNull();
  });

  it("knows which of the app's records are on an invoice, until it's removed, voided or credited", async () => {
    const { billing, as, seller } = setup();
    await seller();
    const billed = async (...refs: string[]) => (await billing.queries.billed(as(1, 1), { refs })).map((b) => b.ref);
    const draft = async (ref: string) => billing.commands.saveDraft(as(1, 1), { about: "client:4", lines: [{ ...lesson, ref }] });
    const removed = await draft("entry:1");
    const voided = await draft("entry:2");
    const credited = await draft("entry:3");
    expect(await billed("entry:1", "entry:2", "entry:3", "entry:4")).toEqual(["entry:1", "entry:2", "entry:3"]);
    expect(await billing.queries.billed(as(1, 2), { refs: ["entry:1"] })).toEqual([]);
    await billing.commands.removeDraft(as(1, 1), { id: removed.id });
    await billing.commands.issue(as(1, 1), { id: voided.id });
    await billing.commands.void(as(1, 1), { id: voided.id });
    await billing.commands.issue(as(1, 1), { id: credited.id });
    const note = await billing.commands.credit(as(1, 1), { invoiceId: credited.id });
    // The credit note is only a draft: the lesson is still billed.
    expect(await billed("entry:1", "entry:2", "entry:3")).toEqual(["entry:3"]);
    await billing.commands.issue(as(1, 1), { id: note.id });
    expect(await billed("entry:1", "entry:2", "entry:3")).toEqual([]);
  });
});
