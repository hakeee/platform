import { button, byLabel, click, mountWeb, submit, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { act, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { orgsContract } from "./contract.js";
import { createOrgsServer } from "./server.js";
import { orgsWeb, slugify } from "./web.js";

// An app's header with the switcher in it.
const shellContract = defineContract({ id: "shell", version: 1, pages: { home: { path: "/home", params: z.object({}) } } });
const shell = webModule({ contract: shellContract, requires: [orgsContract] });
function Header() {
  const [orgId, setOrgId] = useState<number | undefined>(undefined);
  return (
    <>
      <shell.Component of={orgsContract.components.OrgSwitcher} current={orgId} onSwitch={setOrgId} />
      <output>acting in {orgId ?? "none"}</output>
    </>
  );
}
const shellWeb = shell.define({ pages: { home: Header } });

// User 1 runs everything; user 2 is staff who may only read.
const access = (caller: { userId: number }, action: string) => caller.userId === 1 || ["orgs:mine", "orgs:get", "orgs:members"].includes(action);

afterEach(unmountWeb);

function setup(userId: number, path: string, options: Parameters<typeof createOrgsServer>[0] = {}) {
  const t = createTestHost([createOrgsServer(options)], { authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never });
  for (const [id, name] of [
    [1, "Hana"],
    [2, "Jan"],
    [3, "Tereza"],
  ] as const)
    t.sqlite.prepare("UPDATE user SET display_name = ? WHERE id = ?").run(name, id);
  const orgs = t.host.client(orgsContract);
  const mount = () => mountWeb(t, { serve: [orgsContract], modules: [shellWeb, orgsWeb], path, language: "cs", fallbacks: ["en"], userId, access });
  return { ...t, orgs, mount };
}

const text = () => document.body.textContent ?? "";
const member = (userId: number) => document.querySelector<HTMLElement>(`[data-member="${userId}"]`)!;

describe("orgs pages", () => {
  it("creates an org with an address suggested from its name, and opens it", async () => {
    const { orgs, as, mount } = setup(1, "/orgs");
    const web = mount();
    await until(() => expect(text()).toContain("Zatím nepatříte do žádné organizace."));
    await type(byLabel("Název"), "Výcvik Praha s.r.o.");
    expect(byLabel<HTMLInputElement>("Adresa").value).toBe("vycvik-praha-s-r-o");
    await type(byLabel("Adresa"), "praha");
    await submit(byLabel("Název"));
    await until(() => expect(text()).toContain("Výcvik Praha s.r.o."));
    const { org } = (await orgs.queries.mine(as(1), {}))[0]!;
    expect(org.slug).toBe("praha");

    await orgs.commands.create(as(1), { slug: "brno", name: "Brno" });
    await type(byLabel("Název"), "Copy");
    await type(byLabel("Adresa"), "brno");
    await submit(byLabel("Název"));
    await until(() => expect(text()).toContain("Tato adresa je už obsazená."));

    await click(document.querySelector<HTMLAnchorElement>(`[data-org="${org.id}"] a`)!);
    expect(web.history.location()).toBe(`/orgs/${org.id}`);
    await until(() => expect(text()).toContain("Pobočky"));
  });

  it("manages divisions in several languages and members' divisions and dates", async () => {
    const { orgs, as, mount } = setup(1, "/orgs/1");
    const org = await orgs.commands.create(as(1), { slug: "a", name: "A s.r.o." });
    await orgs.commands.saveMember(as(1), { orgId: org.id, userId: 1 });
    mount();
    await until(() => expect(text()).toContain("Žádné pobočky."));

    await type(byLabel("Název pobočky (Čeština)"), "Výcvik");
    await type(byLabel("Název pobočky (English)"), "Training");
    await submit(byLabel("Název pobočky (Čeština)"));
    await until(() => expect(text()).toContain("Výcvik"));
    await type(byLabel("Název pobočky (English)"), "Seminars");
    await submit(byLabel("Název pobočky (English)"));
    await until(() => expect(text()).toContain("Seminars"));
    const [training, seminars] = (await orgs.queries.get(as(1), { orgId: org.id })).divisions;
    expect(training!.name).toEqual({ cs: "Výcvik", en: "Training" });
    expect(seminars!.name).toEqual({ en: "Seminars" });

    await until(() => expect(member(1).textContent).toContain("Vy"));
    expect(member(1).textContent).toContain("Pracuje v celé organizaci");
    expect(document.querySelector(`[data-division="${training!.id}"]`)!.textContent).toContain("Zatím nikdo");
    // Add Jan, then put him in one division for a while.
    await until(() => expect(Array.from(document.querySelectorAll("option")).map((o) => o.textContent)).toContain("Jan"));
    await act(async () => {
      const select = byLabel<HTMLSelectElement>("Osoba");
      select.value = "2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await submit(byLabel("Osoba"));
    await until(() => expect(member(2).textContent).toContain("Jan"));

    await click(button("Upravit", member(2)));
    await click(byLabel("Výcvik", member(2)));
    await type(byLabel("Od", member(2)), "2026-01-01");
    await type(byLabel("Do", member(2)), "2026-06-30");
    await submit(byLabel("Od", member(2)));
    await until(() => expect(member(2).textContent).toContain("Dnes neaktivní"));
    expect(member(2).textContent).toContain("Pracuje v: Výcvik");
    await until(() => expect(document.querySelector(`[data-division="${training!.id}"]`)!.textContent).toContain("Jan"));
    expect(await orgs.queries.membership(as(1), { orgId: org.id, userId: 2 })).toMatchObject({
      divisionIds: [training!.id],
      activeFrom: "2026-01-01",
      activeTo: "2026-06-30",
    });

    await click(button("Odebrat", member(2)));
    expect(member(2).textContent).toContain("Odebrat Jan z organizace A s.r.o.?");
    await click(button("Odebrat", member(2)));
    await until(() => expect(document.querySelector('[data-member="2"]')).toBeNull());
  });

  it("shows staff their org without the controls they can't use", async () => {
    const { orgs, as, mount } = setup(2, "/orgs/1");
    const org = await orgs.commands.create(as(1), { slug: "a", name: "A s.r.o." });
    await orgs.commands.saveDivision(as(1), { orgId: org.id, name: { cs: "Výcvik" } });
    await orgs.commands.saveMember(as(1), { orgId: org.id, userId: 2 });
    mount();
    await until(() => expect(member(2).textContent).toContain("Vy"));
    expect(text()).toContain("Výcvik");
    expect(text()).not.toContain("Údaje");
    expect(text()).not.toContain("Přidat pobočku");
    expect(document.querySelectorAll("button")).toHaveLength(0);
  });
});

describe("membership attributes", () => {
  it("shows a member's declared attributes and edits them with their kinds, asking for the required ones", async () => {
    const { orgs, as, mount } = setup(1, "/orgs/1", {
      attributes: [
        { key: "contract", label: { en: "Contract", cs: "Smlouva" }, kind: "choice", choices: ["HPP", "DPP"], required: true },
        { key: "hours", label: { en: "Hours a week", cs: "Hodin týdně" }, kind: "number" },
        { key: "first_aid", label: { en: "First aid", cs: "První pomoc" }, kind: "yesNo" },
      ],
    });
    const org = await orgs.commands.create(as(1), { slug: "a", name: "A s.r.o." });
    await orgs.commands.saveMember(as(1), { orgId: org.id, userId: 1 });
    await orgs.commands.saveMember(as(1), { orgId: org.id, userId: 2, attributes: { contract: "HPP", badge: "B-17" } });
    mount();
    await until(() => expect(member(2).querySelector('[data-attribute="contract"]')!.textContent).toBe("Smlouva: HPP"));

    await click(button("Upravit", member(1)));
    await submit(byLabel("Od", member(1)));
    await until(() => expect(member(1).textContent).toContain("Vyplňte prosím."));

    await click(button("Upravit", member(2)));
    await act(async () => {
      const select = byLabel<HTMLSelectElement>("Smlouva(povinné)", member(2));
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "DPP");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await type(byLabel("Hodin týdně", member(2)), "20");
    await click(byLabel("Ano", member(2)));
    await submit(byLabel("Od", member(2)));
    await until(() => expect(member(2).textContent).toContain("Hodin týdně: 20"));
    expect(member(2).textContent).toContain("První pomoc: Ano");
    expect((await orgs.queries.membership(as(1), { orgId: org.id, userId: 2 }))!.attributes).toEqual({
      badge: "B-17",
      contract: "DPP",
      hours: 20,
      first_aid: true,
    });
  });
});

describe("OrgSwitcher", () => {
  it("lists the caller's orgs only when there's a choice, and reports the choice", async () => {
    const { orgs, as, mount } = setup(2, "/home");
    const a = await orgs.commands.create(as(1), { slug: "a", name: "A s.r.o." });
    await orgs.commands.saveMember(as(1), { orgId: a.id, userId: 2 });
    const web = mount();
    await until(() => expect(text()).toContain("acting in none"));
    expect(document.querySelector("select")).toBeNull();

    const b = await orgs.commands.create(as(1), { slug: "b", name: "B s.r.o." });
    await orgs.commands.saveMember(as(1), { orgId: b.id, userId: 2 });
    await orgs.commands.create(as(1), { slug: "c", name: "Not mine" });
    web.remount();
    const select = await until(() => byLabel<HTMLSelectElement>("Organizace"));
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["", "A s.r.o.", "B s.r.o."]);
    await act(async () => {
      select.value = String(b.id);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(text()).toContain(`acting in ${b.id}`);
  });

  it("offers a manager only the orgs they're a member of, though they see every org elsewhere", async () => {
    const { orgs, as, mount } = setup(1, "/home");
    const a = await orgs.commands.create(as(1), { slug: "a", name: "A s.r.o." });
    const b = await orgs.commands.create(as(1), { slug: "b", name: "B s.r.o." });
    await orgs.commands.create(as(1), { slug: "c", name: "Not a member" });
    await orgs.commands.saveMember(as(1), { orgId: a.id, userId: 1 });
    await orgs.commands.saveMember(as(1), { orgId: b.id, userId: 1 });
    expect(await orgs.queries.mine(as(1), {})).toHaveLength(3);
    mount();
    const select = await until(() => byLabel<HTMLSelectElement>("Organizace"));
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["", "A s.r.o.", "B s.r.o."]);
  });

  it("suggests addresses and is translated completely", () => {
    expect(slugify("  Žluťoučký kůň — Brno 2 ")).toBe("zlutoucky-kun-brno-2");
    const host = createWebHost({ modules: [orgsWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
