import { button, byLabel, click, mountWeb, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { formsContract } from "./contract.js";
import { createFormsServer } from "./server.js";
import { formsWeb } from "./web.js";

// An app's client page with the client's forms on it.
const clientsContract = defineContract({ id: "clients", version: 1, pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } } });
const clients = webModule({ contract: clientsContract, requires: [formsContract] });
const clientsWeb = clients.define({
  pages: {
    detail: ({ params }: PageProps<typeof clientsContract.pages.detail>) => (
      <clients.Component of={formsContract.components.RecordForms} about={`client:${params.id}`} />
    ),
  },
});

// User 1 builds forms and removes submissions; user 3 fills them in.
const access = (caller: { userId: number }, action: string) => !action.startsWith("forms:manage") || caller.userId === 1;
const authorize = async (caller: { userId: number }, action: string) => access(caller, action);

afterEach(unmountWeb);

function setup() {
  const t = createTestHost([createFormsServer({ access: { client: () => true } })], { authorize: authorize as never });
  const forms = t.host.client(formsContract);
  const mount = (path: string, userId = 1) => mountWeb(t, { serve: [formsContract], modules: [clientsWeb, formsWeb], path, language: "cs", userId, access });
  return { ...t, forms, mount };
}
const text = () => document.body.textContent ?? "";
const waiver = {
  name: "Souhlas",
  portal: true,
  fields: [
    { key: "dog", label: "Jméno psa", kind: "text" as const, required: true },
    { key: "sign", label: "Podpis", kind: "signature" as const, required: true },
  ],
};
const setValue = async (el: HTMLInputElement | HTMLSelectElement, value: string) =>
  act(async () => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });

describe("forms web", () => {
  it("builds a form's fields and saves them; others don't see the builder", async () => {
    const { mount, forms, as } = setup();
    const form = await forms.commands.saveForm(as(1, 1), { name: "Vstupní dotazník" });
    mount(`/forms/${form.id}`);
    await until(() => expect(document.querySelector("h1")?.textContent).toBe("Vstupní dotazník"));
    // No fields yet: the builder opens first.
    await click(await until(() => button("Přidat pole")));
    await type(byLabel("Otázka"), "Jméno psa");
    await click(byLabel("Povinné"));
    await setValue(byLabel<HTMLSelectElement>("Druh"), "choice");
    await click(button("Přidat pole"));
    const second = document.querySelectorAll("ol > li")[1]!;
    await type(byLabel("Otázka", second), "Velikost");
    expect(button("Uložit formulář").disabled).toBe(true);
    await type(byLabel("Možnosti (každá na řádek)", second), "malý\nvelký");
    await click(button("Uložit formulář"));
    await until(async () =>
      expect((await forms.queries.form(as(1, 1), { id: form.id })).fields).toEqual([
        { key: "q1", label: "Jméno psa", kind: "text", required: true },
        { key: "q2", label: "Velikost", kind: "choice", choices: ["malý", "velký"] },
      ]),
    );
    expect(document.querySelector('[aria-label="Náhled"]')?.textContent).toContain("Velikost");
    unmountWeb();

    mount(`/forms/${form.id}`, 3);
    await until(() => expect(text()).toContain("Vyplněné"));
    expect(text()).not.toContain("Pole");
  });

  it("fills a form in about a record, checked first, and opens what was filled in", async () => {
    const { mount, forms, as } = setup();
    const form = await forms.commands.saveForm(as(1, 1), waiver);
    mount("/clients/4", 3);
    await until(() => expect(text()).toContain("Zatím nic nevyplněno."));
    await setValue(byLabel<HTMLSelectElement>("Vyplnit formulář"), String(form.id));
    await click(await until(() => button("Uložit")));
    await until(() => expect(text()).toContain("Některé odpovědi je potřeba opravit."));

    await type(byLabel("Jméno psa(povinné)"), "Rex");
    await type(byLabel("Podpis(povinné)"), "Anna Malá");
    await click(button("Uložit"));
    await until(() => expect(text()).toContain("Podepsal(a) Anna Malá"));
    expect(await forms.queries.submissions(as(1, 1), { about: "client:4" })).toMatchObject([{ answers: { dog: "Rex", sign: "Anna Malá" }, submittedBy: 3 }]);

    await click(button("Otevřít"));
    await click(await until(() => button("Ověřit, že se nezměnil")));
    await until(() => expect(text()).toContain("Od vyplnění beze změny."));
    // Removing needs forms:manageAll, which user 3 doesn't have.
    expect(() => button("Odstranit")).toThrow();
  });

  it("asks the client to fill a form in, and cancels the request", async () => {
    const { mount, forms, as } = setup();
    const form = await forms.commands.saveForm(as(1, 1), waiver);
    mount("/clients/4", 3);
    const ask = await until(() => byLabel<HTMLSelectElement>("Požádat klienta"));
    await setValue(ask, String(form.id));
    await click(button("Požádat klienta"));
    await until(() => expect(text()).toContain("Požádáno u klienta"));
    expect(text()).toContain("čeká");
    expect(await forms.queries.portalForms(as(1, 1), { subject: "client:4", language: "cs" })).toHaveLength(1);
    await click(button("Zrušit"));
    await until(() => expect(text()).toContain("zrušeno"));
    expect(await forms.queries.portalForms(as(1, 1), { subject: "client:4", language: "cs" })).toEqual([]);
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [formsWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
