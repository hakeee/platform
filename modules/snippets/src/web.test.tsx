import { button, byLabel, click, mountWeb, submit, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { snippetsContract } from "./contract.js";
import { createSnippetsServer } from "./server.js";
import { snippetsWeb } from "./web.js";

// An app's lesson note editor with the snippet picker beside it.
const lessonsContract = defineContract({ id: "lessons", version: 1, pages: { note: { path: "/lessons/note", params: z.object({}) } } });
const lessons = webModule({ contract: lessonsContract, requires: [snippetsContract] });
function NoteEditor() {
  const [text, setText] = useState("Dnes: ");
  return (
    <>
      <textarea aria-label="Poznámka" value={text} onChange={(e) => setText(e.target.value)} />
      <lessons.Component of={snippetsContract.components.SnippetPicker} tag="topic" onInsert={(inserted) => setText((t) => t + inserted)} />
    </>
  );
}
const lessonsWeb = lessons.define({ pages: { note: NoteEditor } });

// Only user 1 manages the shared library.
const access = (caller: { userId: number }, action: string) => action !== "snippets:manageShared" || caller.userId === 1;

afterEach(unmountWeb);

function setup(userId: number, path = "/snippets") {
  const t = createTestHost([createSnippetsServer({})], { authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never });
  const snippets = t.host.client(snippetsContract);
  const mount = () => mountWeb(t, { serve: [snippetsContract], modules: [lessonsWeb, snippetsWeb], path, language: "cs", fallbacks: ["en"], userId, access });
  return { ...t, snippets, mount };
}

const text = () => document.body.textContent ?? "";
const item = (id: number) => document.querySelector<HTMLElement>(`[data-snippet="${id}"]`)!;

describe("snippets library", () => {
  it("writes a snippet in the user's languages, filters by tag and search, edits and archives it", async () => {
    const { snippets, as, mount } = setup(2);
    await snippets.commands.create(as(2, 1), { title: { cs: "Odpověď" }, body: { cs: "Děkujeme za zprávu." }, tags: ["reply"] });
    mount();
    await until(() => expect(text()).toContain("Odpověď"));
    expect(text()).toContain("Chybí: English");

    await click(button("Nový úryvek"));
    await type(byLabel("Název (Čeština)"), "Přivolání");
    await type(byLabel("Text (Čeština)"), "Pes přiběhne na zavolání.");
    await type(byLabel("Název (English)"), "Recall");
    await type(byLabel("Text (English)"), "The dog comes when called.");
    await type(byLabel("Štítky"), "topic, recall");
    await submit(byLabel("Nový úryvek"));
    await until(() => expect(text()).toContain("2 úryvky"));
    const [created] = (await snippets.queries.list(as(2, 1), { tag: "topic" }));
    expect(created).toMatchObject({ title: { cs: "Přivolání", en: "Recall" }, tags: ["topic", "recall"], shared: false });
    expect(item(created!.id).textContent).not.toContain("Chybí");

    await click(button("topic"));
    await until(() => expect(text()).not.toContain("Odpověď"));
    await click(button("Vše"));
    await type(byLabel("Hledat úryvky"), "děkujeme");
    await until(() => expect(text()).not.toContain("Přivolání"));
    await type(byLabel("Hledat úryvky"), "");

    await click(button("Upravit", item(created!.id)));
    await type(byLabel("Název (English)"), "");
    await submit(byLabel("Upravit"));
    await until(() => expect(item(created!.id).textContent).toContain("Chybí: English"));
    expect((await snippets.queries.list(as(2, 1), { tag: "topic" }))[0]!.title).toEqual({ cs: "Přivolání" });

    await click(button("Archivovat", item(created!.id)));
    await until(() => expect(document.querySelector(`[data-snippet="${created!.id}"]`)).toBeNull());
    await click(byLabel("Zobrazit archivované"));
    await until(() => expect(item(created!.id).textContent).toContain("Archivovaný"));
  });

  it("refuses empty snippets before sending them", async () => {
    const { mount } = setup(2);
    mount();
    await until(() => expect(text()).toContain("Zatím žádné úryvky."));
    await click(button("Nový úryvek"));
    await type(byLabel("Název (Čeština)"), "Jen název");
    await submit(byLabel("Nový úryvek"));
    expect(text()).toContain("Napište název a text alespoň v jednom jazyce.");
  });

  it("lets only managers of the shared library change and move shared snippets", async () => {
    const { snippets, as, mount } = setup(2);
    const shared = await snippets.commands.create(as(1, 1), { shared: true, title: { en: "Shared" }, body: { en: "For all" } });
    const own = await snippets.commands.create(as(2, 1), { title: { en: "Own" }, body: { en: "Ours" } });
    const web = mount();
    await until(() => expect(text()).toContain("Sdílená knihovna"));
    expect(item(shared.id).textContent).not.toContain("Upravit");
    expect(item(own.id).textContent).toContain("Upravit");
    expect(text()).not.toContain("Přesunout");

    web.actAs(1);
    web.remount();
    await until(() => expect(item(own.id).textContent).toContain("Přesunout do sdílené knihovny"));
    await click(button("Přesunout do sdílené knihovny", item(own.id)));
    await until(async () => expect((await snippets.queries.list(as(3, 2), {})).map((s) => s.id)).toContain(own.id));
    await click(button("Nový úryvek"));
    expect(byLabel("Ve sdílené knihovně")).toBeTruthy();
  });
});

describe("SnippetPicker", () => {
  it("inserts the chosen snippet's text in the user's language, only of the tag asked for", async () => {
    const { snippets, as, mount } = setup(2, "/lessons/note");
    await snippets.commands.create(as(2, 1), { title: { cs: "Přivolání", en: "Recall" }, body: { cs: "přivolání", en: "recall" }, tags: ["topic"] });
    await snippets.commands.create(as(2, 1), { title: { en: "Only English" }, body: { en: "heel" }, tags: ["topic"] });
    await snippets.commands.create(as(2, 1), { title: { cs: "Odpověď" }, body: { cs: "děkujeme" }, tags: ["reply"] });
    mount();

    await click(button("Vložit úryvek"));
    await until(() => expect(text()).toContain("Only English"));
    expect(text()).not.toContain("Odpověď");
    await click(byLabel("Vložit Přivolání"));
    expect(byLabel<HTMLTextAreaElement>("Poznámka").value).toBe("Dnes: přivolání");

    await click(button("Vložit úryvek"));
    await type(byLabel("Hledat úryvky"), "only");
    await until(() => expect(text()).not.toContain("Přivolání"));
    await click(byLabel("Vložit Only English"));
    expect(byLabel<HTMLTextAreaElement>("Poznámka").value).toBe("Dnes: přivoláníheel");
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [snippetsWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
