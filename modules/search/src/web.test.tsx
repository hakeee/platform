import { click, mountWeb, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { createWebHost, memoryHistory, webModule } from "@hakeee/module-host/web";
import { lookupQuery } from "@hakeee/module-kit/records";
import { createTestHost } from "@hakeee/testing";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { searchContract } from "./contract.js";
import { createSearchServer } from "./server.js";
import { searchWeb } from "./web.js";

// The app: a header with the palette, a clients list page and a client page; clients are found by the search.
const clientsContract = defineContract({
  id: "clients",
  version: 1,
  queries: { lookup: lookupQuery },
  pages: { list: { path: "/clients", params: z.object({}) }, detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } },
});
const clientsServer = defineServerModule({
  contract: clientsContract,
  implement: () => ({
    queries: {
      lookup: (_c, { query }) =>
        [
          { ref: "client:4", typeLabel: "Klient", label: "Anna Malá", hint: "Rex" },
          { ref: "invoice:1", typeLabel: "Faktura", label: "Anna – FV1" },
        ].filter((r) => r.label.toLowerCase().includes((query ?? "").toLowerCase())),
    },
  }),
});
const app = webModule({ contract: clientsContract, requires: [searchContract] });
const Header = () => (
  <app.Component of={searchContract.components.CommandPalette} hrefOf={(ref) => (ref.startsWith("client:") ? `/clients/${ref.slice(7)}` : null)} />
);
const appWeb = app.define({
  pages: {
    list: () => (
      <>
        <Header />
        <h1>Seznam klientů</h1>
      </>
    ),
    detail: ({ params }) => <h1>Klient {params.id}</h1>,
  },
  nav: [{ label: "Klienti", to: clientsContract.pages.list }],
});

afterEach(unmountWeb);
const key = (target: EventTarget, init: KeyboardEventInit) =>
  act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init })));

describe("CommandPalette", () => {
  it("opens with Ctrl+K, finds pages and records, and opens one with the keyboard", async () => {
    const t = createTestHost([clientsServer, createSearchServer({ lookup: [clientsContract] })]);
    mountWeb(t, { serve: [searchContract, clientsContract], modules: [appWeb, searchWeb], path: "/clients", language: "cs" });
    await until(() => expect(document.body.textContent).toContain("Seznam klientů"));
    await key(window, { key: "k", ctrlKey: true });
    const input = await until(() => {
      const found = document.querySelector<HTMLInputElement>('input[role="combobox"]');
      expect(found).not.toBeNull();
      return found!;
    });
    // Before typing: the app's pages.
    expect(document.querySelector('[role="group"][aria-label="Stránky"]')?.textContent).toContain("Klienti");

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "anna");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const records = await until(() => {
      const group = document.querySelector('[role="group"][aria-label="Záznamy"]');
      expect(group?.textContent).toContain("Anna Malá");
      return group!;
    });
    // The invoice has no page in this app: listed, not openable.
    expect(records.textContent).toContain("nemá vlastní stránku");
    await key(input, { key: "Enter" });
    await until(() => expect(document.querySelector("h1")?.textContent).toBe("Klient 4"));
  });

  it("opens from its button too, and is translated completely", async () => {
    const t = createTestHost([clientsServer, createSearchServer({ lookup: [clientsContract] })]);
    mountWeb(t, { serve: [searchContract, clientsContract], modules: [appWeb, searchWeb], path: "/clients", language: "cs" });
    await click(await until(() => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.startsWith("Hledat…"))!));
    await until(() => expect(document.querySelector('input[role="combobox"]')).not.toBeNull());
    const host = createWebHost({ modules: [searchWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
