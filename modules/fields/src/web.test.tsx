import { button, byLabel, click, mountWeb, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { fieldsContract } from "./contract.js";
import { createFieldsServer } from "./server.js";
import { fieldsWeb } from "./web.js";

const clientsContract = defineContract({ id: "clients", version: 1, pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } } });
const clients = webModule({ contract: clientsContract, requires: [fieldsContract] });
const clientsWeb = clients.define({
  pages: {
    detail: ({ params }: PageProps<typeof clientsContract.pages.detail>) => (
      <clients.Component of={fieldsContract.components.CustomFields} target={`client:${params.id}`} />
    ),
  },
});
const access = (caller: { userId: number }, action: string) => action !== "fields:manage" || caller.userId === 1;
const authorize = async (caller: { userId: number }, action: string) => access(caller, action);

afterEach(unmountWeb);

function setup() {
  const t = createTestHost([createFieldsServer({ types: { client: { label: { en: "Client", cs: "Klient" }, access: () => true } } })], {
    authorize: authorize as never,
  });
  const fields = t.host.client(fieldsContract);
  const mount = (path: string, userId = 1) => mountWeb(t, { serve: [fieldsContract], modules: [clientsWeb, fieldsWeb], path, language: "cs", userId, access });
  return { ...t, fields, mount };
}
const text = () => document.body.textContent ?? "";

describe("custom fields web", () => {
  it("defines a client field and fills it in on a client's page", async () => {
    const { mount, fields, as } = setup();
    mount("/fields");
    const section = await until(() => {
      const found = document.querySelector('section[aria-label="Klient"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    await act(async () => {
      const kind = byLabel<HTMLSelectElement>("Druh", section);
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(kind, "choice");
      kind.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(button("Přidat pole", section));
    await type(byLabel("Pole", section), "Úroveň");
    await type(byLabel("Možnosti (každá na řádek)", section), "Začátečník\nPokročilý");
    await click(button("Uložit", section));
    await until(async () =>
      expect((await fields.queries.definitions(as(1, 1), { type: "client" }))[0]!.fields).toEqual([
        { key: "f1", label: "Úroveň", kind: "choice", choices: ["Začátečník", "Pokročilý"] },
      ]),
    );
    unmountWeb();

    mount("/clients/4", 3);
    await until(() => expect(text()).toContain("Úroveň—"));
    await click(button("Upravit"));
    await act(async () => {
      const level = byLabel<HTMLSelectElement>("Úroveň");
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(level, "Pokročilý");
      level.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(button("Uložit"));
    await until(() => expect(text()).toContain("ÚroveňPokročilý"));
    expect((await fields.queries.values(as(1, 1), { ref: "client:4" })).values).toEqual({ f1: "Pokročilý" });
  });

  it("shows the definitions read-only to others, and is translated completely", async () => {
    const { mount } = setup();
    mount("/fields", 3);
    await until(() => expect(text()).toContain("Měnit je mohou jen lidé s oprávněním spravovat pole."));
    expect(() => button("Přidat pole")).toThrow();
    const host = createWebHost({ modules: [fieldsWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
