import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { formsContract } from "./contract.js";
import { createFormsServer } from "./server.js";

// Users 1 and 2 manage forms; user 4 may not see client 5.
const authorize = async (caller: { userId: number }, action: string) => !action.startsWith("forms:manage") || caller.userId <= 2;
const submitted: { form: string; via: string; signedBy: string | null; summary: string }[] = [];
const listener = defineServerModule({
  id: "listener",
  requires: [formsContract],
  setup: (ctx) => ctx.on(formsContract, "submitted", (_c, p) => void submitted.push({ form: p.form, via: p.via, signedBy: p.signedBy, summary: p.summary })),
});
// biome-ignore lint: any contract
let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

const NOW = Date.UTC(2026, 11, 1, 9, 0);
function setup() {
  submitted.length = 0;
  const t = createTestHost(
    [
      createFormsServer({ now: () => NOW, access: { client: (call, ref) => ["4", "5"].includes(ref.id) && !(call.userId === 4 && ref.id === "5") } }),
      listener,
      coordinator,
    ],
    { authorize: authorize as never },
  );
  return { ...t, forms: t.host.client(formsContract), db: t.db as unknown as { $client: { prepare(sql: string): { run(...a: unknown[]): unknown } } } };
}

const waiver = {
  name: "Liability waiver",
  description: "Please read and sign before the first lesson.",
  portal: true,
  fields: [
    { key: "terms", label: "Terms", kind: "info" as const, help: "Dogs stay on the lead outside the hall." },
    { key: "dog", label: "Dog's name", kind: "text" as const, required: true },
    { key: "vaccinated", label: "Vaccinated", kind: "yesNo" as const },
    { key: "agree", label: "I agree to the terms", kind: "yesNo" as const, required: true },
    { key: "sign", label: "Signature", kind: "signature" as const, required: true },
  ],
};

describe("forms", () => {
  it("builds forms for managers only, versioning the fields", async () => {
    const { forms, as } = setup();
    await expect(forms.commands.saveForm(as(3, 1), waiver)).rejects.toThrow(/forms:manage/);
    const form = await forms.commands.saveForm(as(1, 1), waiver);
    expect(form).toMatchObject({ name: "Liability waiver", version: 1, portal: true, submissions: 0 });
    expect((await forms.commands.saveForm(as(1, 1), { id: form.id, name: "Waiver" })).version).toBe(1);
    const changed = await forms.commands.saveForm(as(1, 1), { id: form.id, name: "Waiver", fields: waiver.fields.slice(1) });
    expect([changed.version, changed.fields.length]).toEqual([2, 4]);
    await expect(forms.commands.saveForm(as(1, 1), { name: "Bad", fields: [{ key: "a", label: "A", kind: "choice" }] })).rejects.toThrow(/needs choices/);
    expect(await forms.queries.forms(as(3, 2), {})).toEqual([]);
  });

  it("is filled in about a record, checked, signed and fingerprinted; later form changes leave it alone", async () => {
    const { forms, as, db } = setup();
    const form = await forms.commands.saveForm(as(1, 1), waiver);
    await expect(
      forms.commands.submit(as(3, 1), { formId: form.id, about: "client:4", answers: { dog: "Rex", agree: false, sign: "Anna Malá" } }),
    ).rejects.toThrow(/agree required/);
    await expect(forms.commands.submit(as(4, 1), { formId: form.id, about: "client:5", answers: {} })).rejects.toThrow(/no such record/);
    const s = await forms.commands.submit(as(3, 1), {
      formId: form.id,
      about: "client:4",
      answers: { dog: " Rex ", vaccinated: true, agree: true, sign: "Anna Malá", junk: "x" },
    });
    expect(s).toMatchObject({ formName: "Liability waiver", formVersion: 1, about: "client:4", via: "staff", submittedBy: 3, signedBy: "Anna Malá" });
    expect(s.answers).toEqual({ dog: "Rex", vaccinated: true, agree: true, sign: "Anna Malá" });
    expect(s.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(submitted).toEqual([
      {
        form: "Liability waiver",
        via: "staff",
        signedBy: "Anna Malá",
        summary: "Dog's name: Rex\nVaccinated: yes\nI agree to the terms: yes\nSignature: Anna Malá",
      },
    ]);

    await forms.commands.saveForm(as(1, 1), { id: form.id, name: "Waiver 2027", fields: [{ key: "x", label: "X", kind: "text" }] });
    const [kept] = await forms.queries.submissions(as(3, 1), { about: "client:4" });
    expect([kept!.formName, kept!.fields.length]).toEqual(["Liability waiver", 5]);
    expect(await forms.queries.verify(as(3, 1), { id: s.id })).toEqual({ valid: true });
    // Someone edits the stored answers behind the module's back: it shows.
    db.$client.prepare("UPDATE forms_submission SET answers = ? WHERE id = ?").run(JSON.stringify({ ...s.answers, dog: "Max" }), s.id);
    expect(await forms.queries.verify(as(3, 1), { id: s.id })).toEqual({ valid: false });
  });

  it("shows submissions only about records the caller may see; managers remove them", async () => {
    const { forms, as } = setup();
    const form = await forms.commands.saveForm(as(1, 1), { name: "Feedback", fields: [{ key: "how", label: "How was it?", kind: "longText" }] });
    await forms.commands.submit(as(3, 1), { formId: form.id, about: "client:5", answers: { how: "Great" } });
    const general = await forms.commands.submit(as(3, 1), { formId: form.id, answers: { how: "Fine" } });
    expect((await forms.queries.submissions(as(3, 1), { formId: form.id })).length).toBe(2);
    expect((await forms.queries.submissions(as(4, 1), { formId: form.id })).map((s) => s.id)).toEqual([general.id]);
    await expect(forms.queries.verify(as(4, 1), { id: general.id - 1 })).rejects.toThrow(/no such submission/);
    await expect(forms.commands.removeSubmission(as(3, 1), { id: general.id })).rejects.toThrow(/manageAll/);
    expect(await forms.commands.removeSubmission(as(1, 1), { id: general.id })).toEqual({ removed: true });
  });
});

describe("forms in the portal", () => {
  it("asks a client to fill a form in, shows it to them, takes their answers once", async () => {
    const { forms, as } = setup();
    const form = await forms.commands.saveForm(as(1, 1), waiver);
    const internal = await forms.commands.saveForm(as(1, 1), { name: "Internal", fields: [] });
    await expect(forms.commands.request(as(3, 1), { formId: internal.id, about: "client:4" })).rejects.toThrow(/can't be sent/);
    const r = await forms.commands.request(as(3, 1), { formId: form.id, about: "client:4", due: "2026-12-05" });
    // Asking again only moves the due date.
    expect((await forms.commands.request(as(3, 1), { formId: form.id, about: "client:4", due: "2026-12-07" })).id).toBe(r.id);
    expect(await forms.queries.requests(as(3, 1), { about: "client:4" })).toMatchObject([
      { id: r.id, status: "open", due: "2026-12-07", formName: "Liability waiver" },
    ]);

    const actor = as(1, 1);
    const [shown] = await forms.queries.portalForms(actor, { subject: "client:4", language: "en" });
    expect(shown).toMatchObject({ id: String(r.id), title: "Liability waiver", due: "2026-12-07" });
    expect(shown!.fields).toHaveLength(5);
    expect(await forms.queries.portalForms(actor, { subject: "client:5", language: "en" })).toEqual([]);
    await expect(forms.commands.portalSubmit(actor, { subject: "client:5", id: String(r.id), answers: {}, language: "en" })).rejects.toThrow(/no such form/);
    await expect(forms.commands.portalSubmit(actor, { subject: "client:4", id: String(r.id), answers: { dog: "Rex" }, language: "en" })).rejects.toThrow(
      /agree required, sign required/,
    );
    await forms.commands.portalSubmit(actor, {
      subject: "client:4",
      id: String(r.id),
      answers: { dog: "Rex", agree: true, sign: "Anna Malá" },
      language: "en",
    });
    await expect(
      forms.commands.portalSubmit(actor, { subject: "client:4", id: String(r.id), answers: { dog: "Rex", agree: true, sign: "Anna Malá" }, language: "en" }),
    ).rejects.toThrow(/it's done/);

    expect(submitted.at(-1)).toMatchObject({ via: "portal", signedBy: "Anna Malá" });
    const [request] = await forms.queries.requests(as(3, 1), { about: "client:4" });
    expect(request).toMatchObject({ status: "done" });
    const [mine] = await forms.queries.portal(actor, { subject: "client:4", language: "cs" });
    expect(mine).toMatchObject({ section: "forms", title: "Liability waiver (podepsáno: Anna Malá)" });
    expect(mine!.body).toContain("Dog's name: Rex");
    const [s] = await forms.queries.submissions(as(3, 1), { about: "client:4" });
    expect(s).toMatchObject({ via: "portal", submittedBy: null, id: request!.submissionId });
  });

  it("cancels a request, and a rule can ask for a form", async () => {
    const { forms, as } = setup();
    const form = await forms.commands.saveForm(as(1, 1), waiver);
    const { result } = await forms.commands.automate(as(1, 1), {
      action: "request",
      params: { form: String(form.id), about: "client:4", dueInDays: 3 },
      payload: {},
      language: "en",
      ruleId: 1,
    });
    expect((await forms.queries.requests(as(3, 1), { about: "client:4" }))[0]).toMatchObject({ id: result!.requestId, due: "2026-12-04" });
    expect((await forms.commands.cancelRequest(as(3, 1), { id: result!.requestId as number })).status).toBe("cancelled");
    expect(await forms.queries.portalForms(as(1, 1), { subject: "client:4", language: "en" })).toEqual([]);
    const catalog = await forms.queries.automation(as(1, 1), { language: "cs" });
    expect(catalog.actions[0]!.params[0]!.choices).toEqual([{ value: String(form.id), label: "Liability waiver" }]);
  });
});

describe("forms as a source", () => {
  it("tells the assistant, names records, exports and erases", async () => {
    const { forms, as } = setup();
    const form = await forms.commands.saveForm(as(1, 1), waiver);
    const s = await forms.commands.submit(as(3, 1), { formId: form.id, about: "client:4", answers: { dog: "Rex", agree: true, sign: "Anna Malá" } });
    const [item] = await forms.queries.context(as(3, 1), { refs: ["client:4"], language: "en" });
    expect(item!.text).toBe("## Liability waiver (2026-12-01)\nDog's name: Rex\nI agree to the terms: yes\nSignature: Anna Malá");
    expect(await forms.queries.lookup(as(3, 1), { refs: [`submission:${s.id}`, `form:${form.id}`] })).toEqual([
      { ref: `submission:${s.id}`, typeLabel: "Filled-in form", label: "Liability waiver", hint: "2026-12-01" },
      { ref: `form:${form.id}`, typeLabel: "Form", label: "Liability waiver" },
    ]);
    expect((await privacy!.run("export", as(1), "client", 4))[0]!.result).toMatchObject({ forms: [{ form: "Liability waiver", signedBy: "Anna Malá" }] });
    expect(await privacy!.run("erase", as(1), "user", 3)).toEqual([{ module: "forms", result: { anonymized: 1 } }]);
    expect(await privacy!.run("erase", as(1), "client", 4)).toEqual([{ module: "forms", result: { removed: 1 } }]);
  });
});

describe("forms metrics", () => {
  it("counts submissions the caller may see, and open requests", async () => {
    const { forms, as } = setup();
    const form = await forms.commands.saveForm(as(1, 1), { name: "Feedback", fields: [{ key: "how", label: "How was it?", kind: "longText" }] });
    await forms.commands.submit(as(3, 1), { formId: form.id, about: "client:5", answers: { how: "Great" } });
    await forms.commands.submit(as(3, 1), { formId: form.id, answers: { how: "Fine" } });
    const period = { from: "2026-12-01", to: "2026-12-07" };
    expect((await forms.queries.measure(as(3, 1), { metric: "submissions", ...period })).total).toBe(2);
    expect((await forms.queries.measure(as(4, 1), { metric: "submissions", ...period })).total).toBe(1);
    expect((await forms.queries.measure(as(3, 1), { metric: "open", ...period })).total).toBe(0);
  });
});
