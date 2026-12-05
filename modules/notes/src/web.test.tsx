import { button, click, mountWeb, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { afterEach, describe, expect, it } from "vitest";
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
const access = (caller: { userId: number }, action: string) => action !== "notes:manageAll" || caller.userId === 1;
const authorize = async (caller: { userId: number }, action: string) => access(caller, action);
const coordinator = defineServerModule({ id: "coord", setup: () => {} });

afterEach(unmountWeb);

let container: HTMLElement | undefined;
function setup(options: { people?: boolean } = {}) {
  const t = createTestHost([createNotesServer({ access: { client: (call, ref) => ref.id === "4" && call.userId !== 3 } }), coordinator], {
    authorize: authorize as never,
  });
  const notes = t.host.client(notesContract);
  let web: ReturnType<typeof mountWeb> | undefined;
  let user = 1;
  const mount = (unlocked = true) => {
    if (!web)
      web = mountWeb(t, {
        serve: [notesContract],
        modules: [clientsWeb, notesWeb],
        path: "/clients/4",
        language: "cs",
        unlocked,
        userId: user,
        access,
        ...options,
      });
    else web.remount({ unlocked });
    container = web.container;
  };
  const actAs = (userId: number) => {
    user = userId;
    web?.actAs(userId);
  };
  return { ...t, notes, mount, actAs };
}

const text = () => container!.textContent ?? "";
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
    // Without people from the app every note offers its buttons, and the server has the last word.
    const { mount, notes, as, actAs } = setup({ people: false });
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

  it("names authors, says 'Vy' for your own notes, and offers changes only to the author or a manager", async () => {
    const { mount, notes, as, actAs, sqlite } = setup();
    sqlite.prepare("UPDATE user SET display_name = ? WHERE id = ?").run("Tereza", 2);
    const mine = await notes.commands.add(as(1, 1), { target: "client:4", visibility: "staff", text: "Od jedničky" });
    const hers = await notes.commands.add(as(2, 1), { target: "client:4", visibility: "staff", text: "Od Terezy" });
    const note = (id: number) => container!.querySelector<HTMLElement>(`[data-note="${id}"]`)!;

    actAs(2);
    mount();
    await until(() => expect(note(hers.id).textContent).toContain("Vy"));
    await until(() => expect(note(mine.id).textContent).toContain("User 1"));
    expect(note(hers.id).textContent).toContain("Upravit");
    expect(note(mine.id).textContent).not.toContain("Upravit");
    expect(note(mine.id).textContent).not.toContain("Smazat");

    // User 1 manages all notes: they may change Tereza's too.
    actAs(1);
    mount();
    await until(() => expect(note(hers.id).textContent).toContain("Tereza"));
    expect(note(hers.id).textContent).toContain("Upravit");
  });

  it("is translated completely into English and Czech", () => {
    const host = createWebHost({ modules: [notesWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
