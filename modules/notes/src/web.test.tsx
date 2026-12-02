import "@hakeee/testing/dom";
import { LanguageProvider } from "@hakeee/i18n/react";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { ModuleHostProvider, RouterOutlet, createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { notesContract } from "./contract.js";
import { createNotesServer } from "./server.js";
import { notesWeb } from "./web.js";

// An app's own module that shows notes on its client page.
const clientsContract = defineContract({
  id: "clients",
  version: 1,
  pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } },
});
const clients = webModule({ contract: clientsContract, requires: [notesContract] });
function ClientPage({ params }: PageProps<typeof clientsContract.pages.detail>) {
  return <clients.Component of={notesContract.components.NotesPanel} target={`client:${params.id}`} visibilities={["staff", "client", "private"]} />;
}
const clientsWeb = clients.define({ pages: { detail: ClientPage } });

// User 1 manages all notes; users 1 and 2 may see client 4.
const authorize = async (caller: { userId: number }, action: string) => action !== "notes:manageAll" || caller.userId === 1;
const coordinator = defineServerModule({ id: "coord", setup: () => {} });

let container: HTMLElement | undefined;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

function setup() {
  const t = createTestHost([createNotesServer({ access: { client: (call, ref) => ref.id === "4" && call.userId !== 3 } }), coordinator], { authorize: authorize as never });
  const notes = t.host.client(notesContract);
  let caller = t.as(1, 1);
  // The browser's requests, answered in-process by the real notes module as the current caller.
  const fetch = (async (url: string, init: RequestInit) => {
    const op = url.split("/rpc/")[1]!;
    const fn = (notes.queries as Record<string, unknown>)[op] ?? (notes.commands as Record<string, unknown>)[op];
    try {
      const result = await (fn as (c: unknown, i: unknown) => Promise<unknown>)(caller, JSON.parse(String(init.body)));
      return new Response(JSON.stringify(result), { status: 200 });
    } catch (error) {
      const status = (error as { status?: number }).status ?? 500;
      return new Response(JSON.stringify({ error: (error as Error).message }), { status });
    }
  }) as typeof globalThis.fetch;

  const mount = (unlocked = true) => {
    act(() => root?.unmount());
    container?.remove();
    container = document.createElement("div");
    document.body.append(container);
    const host = createWebHost({ modules: [clientsWeb, notesWeb], baseUrl: "/m", history: memoryHistory("/clients/4"), fetch });
    root = createRoot(container);
    act(() =>
      root!.render(
        <LanguageProvider language="cs">
          <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ModuleHostProvider host={host} unlocked={unlocked}>
              <RouterOutlet />
            </ModuleHostProvider>
          </QueryClientProvider>
        </LanguageProvider>,
      ),
    );
  };
  return { ...t, notes, mount, actAs: (userId: number) => (caller = t.as(userId, 1)) };
}

const text = () => container!.textContent ?? "";
const until = (check: () => void) => vi.waitFor(check, { timeout: 2000 });
const button = (label: string, within: ParentNode = container!) => {
  const found = Array.from(within.querySelectorAll("button")).find((b) => b.textContent === label);
  if (!found) throw new Error(`no button "${label}" in: ${text()}`);
  return found;
};
const click = async (el: HTMLElement) => {
  await act(async () => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
};
const type = async (el: HTMLTextAreaElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const composer = () => container!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Napište poznámku…"]')!;
const note = (id: number) => container!.querySelector<HTMLElement>(`[data-note="${id}"]`)!;

describe("NotesPanel", () => {
  it("writes shared and private notes, in the app's language", async () => {
    const { mount, unlock, notes, as } = setup();
    unlock(1);
    mount();
    await until(() => expect(text()).toContain("Zatím žádné poznámky."));

    await type(composer(), "Nervózní u dveří");
    await click(button("Přidat poznámku"));
    await until(() => expect(text()).toContain("Nervózní u dveří"));
    expect(text()).toContain("1 poznámka");
    expect(composer().value).toBe("");

    await click(button("Jen já"));
    expect(text()).toContain("Šifrovaná vaším trezorem");
    await type(composer(), "Platí pozdě");
    await click(button("Přidat poznámku"));
    await until(() => expect(text()).toContain("Platí pozdě"));
    expect(text()).toContain("2 poznámky");
    expect((await notes.queries.list(as(1, 1), { target: "client:4" })).map((n) => n.visibility).sort()).toEqual(["private", "staff"]);

    // Locked: the private note's text stays hidden and private notes can't be written.
    mount(false);
    await until(() => expect(text()).toContain("Soukromá poznámka: odemkněte trezor"));
    expect(text()).toContain("Nervózní u dveří");
    expect(text()).not.toContain("Platí pozdě");
    await click(button("Jen já"));
    expect(text()).toContain("Pro psaní soukromých poznámek odemkněte trezor.");
    expect(composer().disabled).toBe(true);
  });

  it("drafts client notes, finishes, edits and deletes them, and explains refusals", async () => {
    const { mount, notes, as, actAs } = setup();
    mount();
    await until(() => expect(text()).toContain("Zatím žádné poznámky."));

    await click(button("Pro klienta"));
    await type(composer(), "Dnes skvělá práce");
    await click(button("Uložit jako koncept"));
    await until(() => expect(text()).toContain("Dnes skvělá práce"));
    const [draft] = await notes.queries.list(as(1, 1), { target: "client:4" });
    expect(draft).toMatchObject({ visibility: "client", status: "draft" });
    expect(note(draft!.id).textContent).toContain("Koncept");

    await click(button("Označit jako hotovou", note(draft!.id)));
    await until(() => expect(note(draft!.id).textContent).not.toContain("Koncept"));

    await click(button("Upravit", note(draft!.id)));
    await type(note(draft!.id).querySelector("textarea")!, "Dnes výborná práce");
    await click(button("Uložit", note(draft!.id)));
    await until(() => expect(text()).toContain("Dnes výborná práce"));

    // Someone who isn't the author or a manager is told why, in their language.
    actAs(2);
    await click(button("Smazat", note(draft!.id)));
    await click(button("Smazat", note(draft!.id)));
    await until(() => expect(text()).toContain("Tuto poznámku může změnit jen její autor."));

    actAs(1);
    mount();
    await until(() => expect(note(draft!.id)).toBeTruthy());
    await click(button("Smazat", note(draft!.id)));
    expect(text()).toContain("Smazat tuto poznámku?");
    await click(button("Smazat", note(draft!.id)));
    await until(() => expect(text()).toContain("Zatím žádné poznámky."));
  });

  it("is translated completely into English and Czech", () => {
    const host = createWebHost({ modules: [notesWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
