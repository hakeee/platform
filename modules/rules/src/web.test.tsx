import { button, byLabel, click, mountWeb, submit, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { createWebHost, memoryHistory } from "@hakeee/module-host/web";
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

let emailed: { to: string; text: string }[] = [];
let failing = false;

afterEach(unmountWeb);

function setup(access?: (caller: { userId: number }, action: string) => boolean) {
  emailed = [];
  failing = false;
  const t = createTestHost(
    [
      docs,
      createRulesServer({
        triggers: {
          "docs.attached": {
            label: "Připojen dokument",
            contract: docsContract,
            event: "attached",
            fields: ["ref", "name"],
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
  const web = mountWeb(t, { serve: [rulesContract], modules: [rulesWeb], path: "/rules", language: "cs", userId: 2, ...(access ? { access } : {}) });
  return { ...t, rules, documents, web };
}

const text = () => document.body.textContent ?? "";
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
    expect(text()).toContain("Pole ve složených závorkách, např. {ref}, se doplní z události. Pole: ref, name.");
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
    expect(rule(saved!.id).textContent).toContain("Když Připojen dokument · Jen pokud ref začíná na client:, name obsahuje smlouva · Pak Poslat e-mail");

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
    const { rules, as, web } = setup((caller, action) => caller.userId === 1 || action !== "rules:save");
    await rules.commands.save(as(1, 1), {
      name: "Vše",
      trigger: "docs.attached",
      conditions: [],
      actions: [{ type: "email", params: { to: "x", text: "y" } }],
    });
    web.remount();
    await until(() => expect(text()).toContain("Vše"));
    expect(text()).not.toContain("Nové pravidlo");
    expect(text()).not.toContain("Upravit");
    expect(byLabel<HTMLButtonElement>("Pravidlo Vše zapnuto").disabled).toBe(true);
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
