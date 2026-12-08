import { button, byLabel, click, mountWeb, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { billingContract } from "./contract.js";
import { createBillingServer } from "./server.js";
import { billingWeb } from "./web.js";

const clientsContract = defineContract({ id: "clients", version: 1, pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } } });
const clients = webModule({ contract: clientsContract, requires: [billingContract] });
const clientsWeb = clients.define({
  pages: {
    detail: ({ params }: PageProps<typeof clientsContract.pages.detail>) => (
      <clients.Component of={billingContract.components.RecordInvoices} about={`client:${params.id}`} />
    ),
  },
});

// User 1 manages billing; user 3 invoices.
const access = (caller: { userId: number }, action: string) => action !== "billing:manage" || caller.userId === 1;
const authorize = async (caller: { userId: number }, action: string) => access(caller, action);

afterEach(unmountWeb);

async function setup() {
  const t = createTestHost(
    [createBillingServer({ access: { client: () => true }, customerOf: (ref) => (ref.id === "4" ? { name: "Anna Malá", address: "Dlouhá 1" } : null) })],
    { authorize: authorize as never },
  );
  const billing = t.host.client(billingContract);
  await billing.commands.saveSettings(t.as(1, 1), { name: "Studio Praha", vatPayer: true, country: "CZ", iban: "CZ6508000000192000145399" });
  await billing.commands.saveItem(t.as(1, 1), { name: "Private lesson", unit: "h", unitPrice: 600, vatRate: 21 });
  const mount = (path: string, userId = 1) =>
    mountWeb(t, { serve: [billingContract], modules: [clientsWeb, billingWeb], path, language: "cs", userId, access });
  return { ...t, billing, mount };
}
const text = () => document.body.textContent ?? "";
const select = (el: HTMLSelectElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });

describe("billing web", () => {
  it("drafts an invoice for a record, adds a price-list line, issues it and records its payment", async () => {
    const { mount, billing, as } = await setup();
    mount("/clients/4", 3);
    await click(await until(() => button("Nová faktura")));
    // The draft opens with the app's customer.
    await until(() => expect(byLabel<HTMLInputElement>("Jméno").value).toBe("Anna Malá"));
    const lesson = await until(() => byLabel<HTMLSelectElement>("Z ceníku…"));
    const [item] = await billing.queries.items(as(1, 1), {});
    await select(lesson, String(item!.id));
    expect(byLabel<HTMLInputElement>("Položka 1").value).toBe("Private lesson");
    await click(button("Vystavit"));
    await click(await until(() => button("Vystavit", document.querySelector("main")!)));
    await until(() => expect(document.querySelector("article")?.getAttribute("aria-label")).toMatch(/^FV\d{8}$/));
    await until(() => expect(document.querySelector('[role="img"][aria-label="Zaplaťte v bankovní aplikaci"]')).not.toBeNull());
    expect(text()).toContain("DPH 21 %");

    await click(button("Zapsat platbu", document.querySelector('form[aria-label="Zapsat platbu"]')!));
    await until(() => expect(text()).toContain("Uhrazená"));
    const [invoice] = await billing.queries.invoices(as(1, 1), { about: "client:4" });
    expect(invoice).toMatchObject({ status: "paid", total: 726, customer: { name: "Anna Malá" } });
  });

  it("shows the seller's settings read-only to people who can't manage billing", async () => {
    const { mount } = await setup();
    mount("/billing/settings", 3);
    await until(() => expect(text()).toContain("Měnit je mohou jen lidé s oprávněním spravovat fakturaci."));
    expect(byLabel<HTMLInputElement>("Jméno").disabled).toBe(true);
    expect(() => button("Přidat položku")).toThrow();
    unmountWeb();
    mount("/billing/settings", 1);
    await type(await until(() => byLabel("Název")), "Agility course");
    await click(button("Přidat položku"));
    await until(() => expect(text()).toContain("Agility course"));
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [billingWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
