import { button, byLabel, click, mountWeb, submit, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { automateCommand, automationQuery, defineAutomation } from "@hakeee/module-kit/automation";
import { defineRecords, lookupQuery, matchesQuery } from "@hakeee/module-kit/records";
import { createTestHost } from "@hakeee/testing";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { rulesContract } from "./contract.js";
import { createRulesServer } from "./server.js";
import { parseValue, rulesWeb } from "./web.js";

// A stand-in for the files module: "attach" emits `attached`.
const docsContract = defineContract({
  id: "docs",
  version: 1,
  commands: { attach: { input: z.object({ id: z.number(), ref: z.string(), name: z.string(), orgId: z.number() }), output: z.object({}), vault: false } },
  events: { attached: z.object({ id: z.number(), ref: z.string(), name: z.string(), orgId: z.number() }) },
});
const docs = defineServerModule({
  contract: docsContract,
  implement: (ctx) => ({ commands: { attach: async (call, p) => (await ctx.emit(call, "attached", p), {}) } }),
});

// A stand-in for an automation source (like tasks): an event with a person in it, and an action taking people.
const jobsContract = defineContract({
  id: "jobs",
  version: 1,
  queries: { automation: automationQuery, lookup: lookupQuery },
  commands: { automate: automateCommand },
  events: { finished: z.object({ jobId: z.number(), orgId: z.number(), ownerId: z.number(), siteId: z.number() }) },
});
let notified: Record<string, unknown>[] = [];
const jobs = defineServerModule({
  contract: jobsContract,
  implement: () => {
    const automation = defineAutomation({
      triggers: {
        finished: {
          label: { en: "A job is finished", cs: "Práce je hotová" },
          fields: [
            { path: "ownerId", label: { en: "Owner", cs: "Vlastník" }, kind: "person" },
            { path: "siteId", label: { en: "Site", cs: "Místo" }, kind: "number", ref: "site" },
            { path: "hours", label: { en: "Hours", cs: "Hodiny" }, kind: "number" },
            { path: "due", label: { en: "Due", cs: "Termín" }, kind: "date" },
            {
              path: "size",
              label: { en: "Size", cs: "Velikost" },
              choices: [
                { value: "s", label: { en: "Small", cs: "Malá" } },
                { value: "l", label: { en: "Large", cs: "Velká" } },
              ],
            },
          ],
          idFrom: ["jobId"],
        },
      },
      actions: {
        notify: {
          label: { en: "Notify people", cs: "Upozornit lidi" },
          params: [
            { key: "people", label: { en: "People", cs: "Komu" }, kind: "people", required: true },
            { key: "body", label: { en: "Text", cs: "Text" }, kind: "longText" },
            { key: "urgent", label: { en: "Urgent", cs: "Naléhavé" }, kind: "boolean" },
            { key: "site", label: { en: "At site", cs: "Na místě" }, kind: "number", ref: "site" },
          ],
          run: (_call, params) => void notified.push(params),
        },
      },
    });
    const sites = [
      { id: 1, label: "Brno hall" },
      { id: 2, label: "Praha garden" },
    ];
    const records = defineRecords({
      site: {
        label: { en: "Site", cs: "Místo" },
        search: (_call, query) => sites.filter((x) => matchesQuery(x.label, query)),
        get: (_call, ids) => sites.filter((x) => ids.includes(String(x.id))),
      },
    });
    return { queries: { automation: automation.catalog, lookup: records.lookup }, commands: { automate: automation.automate } };
  },
});

// An app's client page showing the rules that name the client.
const clientsContract = defineContract({
  id: "clients",
  version: 1,
  pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } },
});
const clients = webModule({ contract: clientsContract, requires: [rulesContract] });
function ClientPage({ params }: PageProps<typeof clientsContract.pages.detail>) {
  return <clients.Component of={rulesContract.components.RecordRules} record={`client:${params.id}`} title="Pravidla klienta" />;
}
const clientsWeb = clients.define({ pages: { detail: ClientPage } });

let emailed: { to: string; text: string }[] = [];
let failing = false;

afterEach(unmountWeb);

function setup(
  access?: (caller: { userId: number }, action: string) => boolean,
  path = "/rules",
  docFields: readonly (string | { path: string; label: string; kind: "ref" })[] = ["ref", "name"],
) {
  emailed = [];
  notified = [];
  failing = false;
  const t = createTestHost(
    [
      docs,
      jobs,
      createRulesServer({
        automation: [jobsContract],
        tickMs: 0,
        timeZone: "Europe/Prague",
        now: () => Date.parse("2026-12-07T06:00:00Z"),
        triggers: {
          "docs.attached": {
            label: "Připojen dokument",
            contract: docsContract,
            event: "attached",
            fields: docFields,
            orgOf: (p: { orgId: number }) => p.orgId,
            eventId: (p: { id: number; ref: string }) => `${p.id}@${p.ref}`,
          },
        },
        actions: {
          email: {
            label: "Poslat e-mail",
            params: ["to", "text"],
            run: (_actor, params) => {
              if (failing) throw new Error("mail server down");
              emailed.push({ to: String(params.to), text: String(params.text) });
            },
          },
        },
        actorOf: () => ({ userId: 9, sessionId: "automation" }),
        maxFailures: 2,
      }),
    ],
    access ? { authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never } : {},
  );
  const rules = t.host.client(rulesContract);
  const documents = t.host.client(docsContract);
  const web = mountWeb(t, {
    serve: [rulesContract],
    modules: [rulesWeb, clientsWeb],
    path,
    language: "cs",
    userId: 2,
    ...(access ? { access } : {}),
  });
  return { ...t, rules, documents, web };
}

const text = () => document.body.textContent ?? "";
const option = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.startsWith(label));
const rule = (id: number) => document.querySelector<HTMLElement>(`[data-rule="${id}"]`)!;
async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("rules page", () => {
  it("writes a rule from the app's triggers and actions, which then runs on events", async () => {
    const { rules, documents, as, web } = setup();
    await until(() => expect(text()).toContain("Zatím žádná pravidla."));
    await click(button("Nové pravidlo"));
    await type(byLabel("Název"), "Smlouvy klientům");
    await submit(byLabel("Název"));
    expect(text()).toContain("Zadejte název pravidla, událost a alespoň jednu akci.");

    await choose(byLabel("Událost"), "docs.attached");
    await click(button("Přidat podmínku"));
    await choose(byLabel("Pole"), "ref");
    await choose(byLabel("Test"), "startsWith");
    await type(byLabel("Hodnota"), "client:");
    await click(button("Přidat podmínku"));
    await choose(byLabel("Pole", document.querySelector('[data-condition="1"]')!), "name");
    await choose(byLabel("Test", document.querySelector('[data-condition="1"]')!), "contains");
    await type(byLabel("Hodnota", document.querySelector('[data-condition="1"]')!), "smlouva");
    await choose(byLabel("Akce"), "email");
    expect(text()).toContain("Napište { a vložte hodnotu z události nebo z předchozí akce, např. {ref}.");
    await type(byLabel("to"), "{ref}@clients.example");
    await type(byLabel("text"), "Připojeno: {name}");
    await submit(byLabel("Název"));

    await until(() => expect(text()).toContain("Smlouvy klientům"));
    const [saved] = await rules.queries.list(as(2, 1), {});
    expect(saved).toMatchObject({
      trigger: "docs.attached",
      enabled: true,
      conditions: [
        { path: "ref", op: "startsWith", value: "client:" },
        { path: "name", op: "contains", value: "smlouva" },
      ],
      actions: [{ type: "email", params: { to: "{ref}@clients.example", text: "Připojeno: {name}" } }],
    });
    const steps = [...rule(saved!.id).querySelectorAll("[data-step]")].map((s) => s.textContent);
    expect(steps).toEqual([
      "KdyžPřipojen dokumentAplikace",
      "Jen pokudref začíná na client:, name obsahuje smlouva",
      "PakPoslat e-mailto: {ref}@clients.example · text: Připojeno: {name}",
    ]);

    await documents.commands.attach(as(2, 1), { id: 1, ref: "client:4", name: "Smlouva.pdf", orgId: 1 });
    await documents.commands.attach(as(2, 1), { id: 2, ref: "invoice:4", name: "Smlouva.pdf", orgId: 1 });
    expect(emailed).toEqual([{ to: "client:4@clients.example", text: "Připojeno: Smlouva.pdf" }]);
    web.remount();
    await click(await until(() => button("Běhy", rule(saved!.id))));
    await until(() => expect(rule(saved!.id).textContent).toContain("Hotovo"));
  });

  it("shows a rule that switched itself off, and switches it back on", async () => {
    const { rules, documents, as, web } = setup();
    const saved = await rules.commands.save(as(2, 1), {
      name: "Vše",
      trigger: "docs.attached",
      conditions: [],
      actions: [{ type: "email", params: { to: "x", text: "y" } }],
    });
    failing = true;
    await documents.commands.attach(as(2, 1), { id: 1, ref: "a", name: "a", orgId: 1 });
    await documents.commands.attach(as(2, 1), { id: 2, ref: "a", name: "a", orgId: 1 });
    web.remount();
    await until(() => expect(rule(saved.id).textContent).toContain("Vypnulo se po 2 selháních za sebou"));
    expect(rule(saved.id).textContent).toContain("Vypnuto");
    await click(button("Běhy", rule(saved.id)));
    await until(() => expect(rule(saved.id).textContent).toContain("mail server down"));

    await click(byLabel("Pravidlo Vše zapnuto"));
    await until(() => expect(rule(saved.id).textContent).toContain("Zapnuto"));
    expect((await rules.queries.list(as(2, 1), {}))[0]).toMatchObject({ enabled: true, failures: 0 });
  });

  it("edits and deletes rules", async () => {
    const { rules, as, web } = setup();
    const saved = await rules.commands.save(as(2, 1), {
      name: "Staré",
      trigger: "docs.attached",
      conditions: [{ path: "ref", op: "in", value: ["client:4", 5] }],
      actions: [{ type: "email", params: { to: "x", text: "y" } }],
    });
    web.remount();
    await click(await until(() => button("Upravit", rule(saved.id))));
    expect(byLabel<HTMLInputElement>("Hodnota").value).toBe("client:4, 5");
    await type(byLabel("Název"), "Nové");
    await click(button("Odebrat podmínku"));
    await submit(byLabel("Název"));
    await until(() => expect(rule(saved.id).textContent).toContain("Nové"));
    expect((await rules.queries.list(as(2, 1), {}))[0]!.conditions).toEqual([]);

    await click(button("Smazat", rule(saved.id)));
    expect(text()).toContain("Smazat pravidlo Nové?");
    await click(button("Smazat", rule(saved.id)));
    await until(() => expect(text()).toContain("Zatím žádná pravidla."));
  });

  it("shows rules read-only to people who may not change them", async () => {
    const { rules, as, web } = setup((caller, action) => caller.userId === 1 || action !== "rules:manage");
    await rules.commands.save(as(1, 1), {
      name: "Vše",
      trigger: "docs.attached",
      conditions: [],
      actions: [{ type: "email", params: { to: "x", text: "y" } }],
    });
    const [rule] = await rules.queries.list(as(1, 1), {});
    await expect(rules.commands.setEnabled(as(2, 1), { id: rule!.id, enabled: false })).rejects.toMatchObject({ status: 403 });
    await expect(rules.commands.remove(as(2, 1), { id: rule!.id })).rejects.toMatchObject({ status: 403 });
    web.remount();
    await until(() => expect(text()).toContain("Vše"));
    expect(text()).not.toContain("Nové pravidlo");
    expect(text()).not.toContain("Upravit");
    expect(byLabel<HTMLButtonElement>("Pravidlo Vše zapnuto").disabled).toBe(true);
  });

  it("offers a module's event fields for its params: the owner for people, a yes/no for flags", async () => {
    const { rules, as } = setup();
    await until(() => expect(text()).toContain("Zatím žádná pravidla."));
    await click(button("Nové pravidlo"));
    await type(byLabel("Název"), "Hotovo vlastníkovi");
    await choose(byLabel("Událost"), "jobs.finished");
    await choose(byLabel("Akce"), "jobs.notify");
    await click(byLabel("Z události: Vlastník"));
    await click(byLabel("User 3"));
    await type(byLabel("Text"), "Práce {jobId} je hotová");
    await choose(byLabel("Naléhavé"), "true");
    await submit(byLabel("Název"));
    await until(() => expect(text()).toContain("Hotovo vlastníkovi"));
    const [saved] = await rules.queries.list(as(2, 1), {});
    expect(saved!.actions).toEqual([{ type: "jobs.notify", params: { people: ["{ownerId}", "3"], body: "Práce {jobId} je hotová", urgent: "true" } }]);
    await until(() => expect(rule(saved!.id).textContent).toContain("Upozornit lidiKomu: {ownerId}, User 3 · Text: Práce {jobId} je hotová · Naléhavé: Ano"));
  });

  it("picks a condition's value to fit the field: a person, values from the field's list", async () => {
    const { rules, as } = setup();
    await until(() => expect(text()).toContain("Zatím žádná pravidla."));
    await click(button("Nové pravidlo"));
    await type(byLabel("Název"), "Velké práce Usera 3");
    await choose(byLabel("Událost"), "jobs.finished");
    await click(button("Přidat podmínku"));
    await choose(byLabel("Pole"), "ownerId");
    await choose(byLabel("Hodnota"), "3");
    await click(button("Přidat podmínku"));
    const second = document.querySelector<HTMLElement>('[data-condition="1"]')!;
    await choose(second.querySelector<HTMLSelectElement>('[aria-label="Pole"]')!, "size");
    await choose(second.querySelector<HTMLSelectElement>('[aria-label="Test"]')!, "in");
    await click(byLabel("Malá"));
    await click(byLabel("Velká"));
    await choose(byLabel("Akce"), "email");
    await type(byLabel("to"), "x");
    await submit(byLabel("Název"));
    await until(() => expect(text()).toContain("Velké práce Usera 3"));
    const [saved] = await rules.queries.list(as(2, 1), {});
    expect(saved!.conditions).toEqual([
      { path: "ownerId", op: "eq", value: 3 },
      { path: "size", op: "in", value: ["s", "l"] },
    ]);
    await until(() => expect(rule(saved!.id).querySelector('[data-step="if"]')?.textContent).toContain("Vlastník je User 3, Velikost je jedno z Malá, Velká"));
  });

  it("compares numbers and days, offering only the comparisons that fit the field", async () => {
    const { rules, as } = setup();
    await until(() => expect(text()).toContain("Zatím žádná pravidla."));
    await click(button("Nové pravidlo"));
    await type(byLabel("Název"), "Dlouhé práce po termínu");
    await choose(byLabel("Událost"), "jobs.finished");
    await click(button("Přidat podmínku"));
    await choose(byLabel("Pole"), "hours");
    const ops = () => Array.from(byLabel<HTMLSelectElement>("Test").options).map((o) => o.textContent);
    expect(ops()).toEqual(["je", "není", "je víc než", "je méně než", "je jedno z", "je vyplněno"]);
    await choose(byLabel("Test"), "gt");
    expect(byLabel<HTMLInputElement>("Hodnota").type).toBe("number");
    await type(byLabel("Hodnota"), "8");

    await click(button("Přidat podmínku"));
    const second = document.querySelector<HTMLElement>('[data-condition="1"]')!;
    await choose(second.querySelector<HTMLSelectElement>('[aria-label="Pole"]')!, "due");
    expect(Array.from(second.querySelector<HTMLSelectElement>('[aria-label="Test"]')!.options).map((o) => o.textContent)).toEqual([
      "je",
      "je po",
      "je před",
      "je vyplněno",
    ]);
    await choose(second.querySelector<HTMLSelectElement>('[aria-label="Test"]')!, "lt");
    expect(byLabel<HTMLInputElement>("Hodnota", second).type).toBe("date");
    await type(byLabel("Hodnota", second), "2027-03-01");
    await choose(byLabel("Akce"), "email");
    await type(byLabel("to"), "x");
    await submit(byLabel("Název"));
    await until(() => expect(text()).toContain("Dlouhé práce po termínu"));
    const [saved] = await rules.queries.list(as(2, 1), {});
    expect(saved!.conditions).toEqual([
      { path: "hours", op: "gt", value: 8 },
      { path: "due", op: "lt", value: "2027-03-01" },
    ]);
    expect(rule(saved!.id).querySelector('[data-step="if"]')?.textContent).toContain("Hodiny je víc než 8, Termín je před 2027-03-01");
  });

  it("searches records for params and conditions, and shows them by name", async () => {
    const { rules, as } = setup();
    await until(() => expect(text()).toContain("Zatím žádná pravidla."));
    await click(button("Nové pravidlo"));
    await type(byLabel("Název"), "Brno");
    await choose(byLabel("Událost"), "jobs.finished");
    await click(button("Přidat podmínku"));
    await choose(byLabel("Pole"), "siteId");
    await type(byLabel("Hledat: Hodnota"), "brno");
    await until(() => expect(option("Brno hall")).toBeTruthy());
    await click(option("Brno hall")!);
    await choose(byLabel("Akce"), "jobs.notify");
    await click(byLabel("User 3"));
    await act(async () => byLabel("Hledat: Na místě").focus());
    await until(() => expect(option("Z události: Místo")).toBeTruthy());
    await click(option("Z události: Místo")!);
    await submit(byLabel("Název"));
    await until(() => expect(text()).toContain("Brno"));
    const [saved] = await rules.queries.list(as(2, 1), {});
    expect(saved!.conditions).toEqual([{ path: "siteId", op: "eq", value: 1 }]);
    expect(saved!.actions[0]!.params).toMatchObject({ site: "{siteId}" });
    await until(() => expect(rule(saved!.id).querySelector('[data-step="if"]')?.textContent).toContain("Místo je Brno hall"));
    expect(await rules.queries.lookup(as(2, 1), { refs: ["site:2", "client:4"] })).toEqual([{ ref: "site:2", typeLabel: "Site", label: "Praha garden" }]);
  });

  it("offers the values available in a text box on {, and flags ones that won't be there", async () => {
    setup();
    await until(() => expect(text()).toContain("Zatím žádná pravidla."));
    await click(button("Nové pravidlo"));
    await choose(byLabel("Událost"), "docs.attached");
    await choose(byLabel("Akce"), "email");
    const box = byLabel<HTMLInputElement>("text");
    await type(box, "Připojeno {na");
    const menu = document.querySelector('[role="listbox"][aria-label="Hodnoty k použití"]')!;
    expect([...menu.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(["Z události: name{name}"]);
    await act(async () => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(box.value).toBe("Připojeno {name}");
    expect(document.querySelector('[aria-label="Hodnoty k použití"]')).toBeNull();
    await type(box, "Připojeno {nope} k {ref}");
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Tady nejsou k dispozici: {nope}");
  });

  it("writes a weekly schedule and shows when it runs next", async () => {
    const { rules, as } = setup();
    await until(() => expect(text()).toContain("Zatím žádná pravidla."));
    await click(button("Nové pravidlo"));
    await type(byLabel("Název"), "Pondělní přehled");
    await choose(byLabel("Událost"), "rules.schedule");
    await click(byLabel("St")); // Monday is ticked already; Wednesday too
    await type(byLabel("V"), "09:30");
    await choose(byLabel("Akce"), "email");
    await type(byLabel("to"), "tym@example.com");
    await type(byLabel("text"), "Přehled za {date}");
    await submit(byLabel("Název"));
    await until(() => expect(text()).toContain("Pondělní přehled"));
    const [saved] = await rules.queries.list(as(2, 1), {});
    expect(saved).toMatchObject({ trigger: "rules.schedule", timing: { every: "week", days: [0, 2], time: "09:30" } });
    expect(rule(saved!.id).textContent).toContain("Každý týden (Po, St) v 09:30");
    const coming = document.querySelector('[aria-label="Brzy poběží"]')!;
    await until(() => expect(coming.querySelectorAll("li")).toHaveLength(2));
    expect(coming.textContent).toContain("Pondělní přehled");
  });

  it("shows the latest runs as a strip", async () => {
    const { rules, documents, as, web } = setup();
    const saved = await rules.commands.save(as(2, 1), {
      name: "Vše",
      trigger: "docs.attached",
      conditions: [],
      actions: [{ type: "email", params: { to: "x", text: "y" } }],
    });
    await documents.commands.attach(as(2, 1), { id: 1, ref: "a", name: "a", orgId: 1 });
    failing = true;
    await documents.commands.attach(as(2, 1), { id: 2, ref: "a", name: "a", orgId: 1 });
    web.remount();
    await until(() => expect(rule(saved.id).querySelectorAll("[data-run]")).toHaveLength(2));
    expect([...rule(saved.id).querySelectorAll("[data-run]")].map((r) => r.getAttribute("data-run"))).toEqual(["ok", "failed"]);
    expect(rule(saved.id).textContent).toContain("Poslední běhy: 1 hotovo, 1 selhalo, 0 přeskočeno");
  });

  it("maps the rules: picking an event lights up its rules and what they do", async () => {
    const { rules, as, web } = setup();
    const email = await rules.commands.save(as(2, 1), {
      name: "E-mail klientovi",
      trigger: "docs.attached",
      conditions: [],
      actions: [{ type: "email", params: { to: "x", text: "y" } }],
    });
    const notify = await rules.commands.save(as(2, 1), {
      name: "Upozornit vlastníka",
      trigger: "jobs.finished",
      conditions: [],
      actions: [{ type: "jobs.notify", params: { people: "{ownerId}" } }],
    });
    web.remount();
    await until(() => expect(rule(email.id)).toBeTruthy());
    await click(button("Mapa"));
    const node = (step: string, key: string | number) => document.querySelector<HTMLElement>(`[data-map="${step}"][data-key="${key}"]`)!;
    await until(() => expect(node("when", "docs.attached")).toBeTruthy());
    expect(node("when", "docs.attached").textContent).toContain("1 pravidlo");
    expect(node("then", "jobs.notify").textContent).toContain("Upozornit lidi");
    expect(node("if", email.id).getAttribute("data-lit")).toBeNull();

    await click(node("when", "jobs.finished"));
    expect(node("if", notify.id).getAttribute("data-lit")).toBe("true");
    expect(node("then", "jobs.notify").getAttribute("data-lit")).toBe("true");
    expect(node("if", email.id).getAttribute("data-lit")).toBe("false");
    expect(node("then", "email").getAttribute("data-lit")).toBe("false");

    await click(node("then", "email"));
    expect(node("when", "docs.attached").getAttribute("data-lit")).toBe("true");
    expect(node("when", "jobs.finished").getAttribute("data-lit")).toBe("false");
    await click(button("Zobrazit vše"));
    expect(node("when", "jobs.finished").getAttribute("data-lit")).toBeNull();
  });

  it("shows the rules that name a record on its page, then those for every record of its kind", async () => {
    // The document's record is typed here, so a rule with no condition on it is about every record.
    const { rules, as, web } = setup(undefined, "/clients/4", [{ path: "ref", label: "Záznam", kind: "ref" }, "name"]);
    await until(() => expect(text()).toContain("Žádné pravidlo se tohoto záznamu netýká."));
    const mine = await rules.commands.save(as(2, 1), {
      name: "Smlouvy klienta 4",
      trigger: "docs.attached",
      conditions: [{ path: "ref", op: "eq", value: "client:4" }],
      actions: [{ type: "email", params: { to: "x", text: "{name}" } }],
    });
    await rules.commands.save(as(2, 1), {
      name: "Klient 5",
      trigger: "docs.attached",
      conditions: [{ path: "ref", op: "eq", value: "client:5" }],
      actions: [{ type: "email", params: { to: "x", text: "y" } }],
    });
    const every = await rules.commands.save(as(2, 1), {
      name: "Každý dokument",
      trigger: "docs.attached",
      conditions: [],
      actions: [{ type: "email", params: { to: "x", text: "y" } }],
    });
    web.remount();
    await until(() => expect(rule(mine.id)).toBeTruthy());
    expect(text()).toContain("Pravidla klienta");
    expect(text()).not.toContain("Klient 5");
    expect(document.querySelector('[data-rules="record"]')!.contains(rule(mine.id))).toBe(true);
    expect(document.querySelector('[data-rules="kind"]')!.contains(rule(every.id))).toBe(true);
    expect(text()).toContain("Pro všechny záznamy tohoto druhu");
    expect(rule(mine.id).querySelector('[data-step="when"]')?.textContent).toContain("Připojen dokument");
    expect(rule(mine.id).querySelector('[data-step="then"]')?.textContent).toContain("Poslat e-mail");
    expect(document.querySelector('a[href$="/rules"]')?.textContent).toBe("Všechna pravidla");
  });

  it("flags saved rules that use values or steps that aren't there any more", async () => {
    const { rules, as, sqlite, web } = setup();
    const saved = await rules.commands.save(as(2, 1), {
      name: "Starý",
      trigger: "docs.attached",
      conditions: [],
      actions: [{ type: "email", params: { to: "x", text: "{name}" } }],
    });
    // As if saved before placeholders were checked, and with an action since removed.
    sqlite.prepare("UPDATE rules_rule SET actions = ? WHERE id = ?").run(
      JSON.stringify([
        { type: "email", params: { to: "x", text: "{gone}" } },
        { type: "sms.send", params: {} },
      ]),
      saved.id,
    );
    web.remount();
    await until(() => expect(rule(saved.id).querySelector("[data-problems]")).toBeTruthy());
    expect([...rule(saved.id).querySelectorAll("[data-problems] li")].map((li) => li.textContent)).toEqual([
      "Krok 2 (sms.send) už není k dispozici: pravidlo selže.",
      "Krok 1 používá {gone}, které událost ani předchozí kroky neposkytují: upravte pravidlo.",
    ]);
  });

  it("reads typed values as numbers, booleans and lists, and is translated completely", () => {
    expect(parseValue("eq", " 4 ")).toBe(4);
    expect(parseValue("eq", "true")).toBe(true);
    expect(parseValue("eq", "client:4")).toBe("client:4");
    expect(parseValue("in", "a, 5,, b")).toEqual(["a", 5, "b"]);
    expect(parseValue("contains", "12")).toBe("12");
    expect(parseValue("exists", "x")).toBeUndefined();
    const host = createWebHost({ modules: [rulesWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
