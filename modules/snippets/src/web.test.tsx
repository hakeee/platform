import { button, byLabel, click, mountWeb, submit, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { act, useState } from "react";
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

function setup(userId: number, path = "/snippets", options: Parameters<typeof createSnippetsServer>[0] = {}) {
  const t = createTestHost([createSnippetsServer(options)], {
    authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never,
  });
  const snippets = t.host.client(snippetsContract);
  const mount = () => mountWeb(t, { serve: [snippetsContract], modules: [lessonsWeb, snippetsWeb], path, language: "cs", fallbacks: ["en"], userId, access });
  return { ...t, snippets, mount };
}

const text = () => document.body.textContent ?? "";

const page = () => document.querySelector<HTMLElement>("[data-page-view]")!;
const tree = (id: number) => document.querySelector<HTMLElement>(`nav [data-page="${id}"]`)!;

describe("pages", () => {
  it("keeps private pages in their own section, and moves a page between private and the team's", async () => {
    const { snippets, as, mount } = setup(2);
    const team = await snippets.commands.create(as(2, 1), { title: { cs: "Plán kurzu" } });
    mount();
    await click(await until(() => button("Nová soukromá stránka")));
    await until(() => expect(page()?.textContent).toContain("Tuto stránku vidíte jen vy."));
    const [mine] = (await snippets.queries.list(as(2, 1), {})).filter((s) => s.private);
    expect(mine).toBeTruthy();
    expect(document.querySelector('section[aria-label="Soukromé"]')?.querySelector(`[data-page="${mine!.id}"]`)).not.toBeNull();
    expect(await snippets.queries.list(as(3, 1), {})).toHaveLength(1);

    // The team's page goes private from its menu, and comes back.
    const choose = async (scope: HTMLElement, label: string) => {
      await act(
        async () =>
          void button("Možnosti stránky", scope).dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event),
      );
      const item = await until(() => {
        const found = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent === label);
        if (!found) throw new Error(`no "${label}" yet`);
        return found;
      });
      await click(item);
    };
    await choose(tree(team.id), "Udělat soukromou");
    await until(() => expect(document.querySelector('section[aria-label="Soukromé"]')?.querySelector(`[data-page="${team.id}"]`)).not.toBeNull());
    expect(await snippets.queries.list(as(3, 1), {})).toEqual([]);
    await choose(tree(team.id), "Přesunout do našich stránek (uvidí ji tým)");
    await until(() => expect(document.querySelector('section[aria-label="Naše stránky"]')?.querySelector(`[data-page="${team.id}"]`)).not.toBeNull());
  });

  it("keeps a page for a division from its menu, marked in the tree and on the page", async () => {
    // User 2 works in Výcvik (1); user 3 in Semináře (2).
    const { snippets, as, mount } = setup(2, "/snippets", {
      divisions: {
        list: (_call, language) => [
          { id: 1, name: language === "cs" ? "Výcvik" : "Training" },
          { id: 2, name: language === "cs" ? "Semináře" : "Seminars" },
        ],
        mine: (call) => (call.userId === 2 ? [1] : [2]),
      },
    });
    const plan = await snippets.commands.create(as(2, 1), { title: { cs: "Plán výcviku" } });
    mount();
    await until(() => expect(tree(plan.id)).toBeTruthy());
    await act(
      async () =>
        void button("Možnosti stránky", tree(plan.id)).dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event),
    );
    const items = await until(() => {
      const found = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].map((m) => m.textContent);
      if (!found.includes("Jen pro pobočku Výcvik")) throw new Error("no division items yet");
      return found;
    });
    // Only divisions the person works in.
    expect(items).not.toContain("Jen pro pobočku Semináře");
    await click([...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent === "Jen pro pobočku Výcvik")!);
    await until(() => expect(tree(plan.id).querySelector("[data-division]")?.textContent).toBe("Výcvik"));
    expect(await snippets.queries.list(as(3, 1), {})).toEqual([]);

    await click(tree(plan.id).querySelector("a")!);
    await until(() => expect(page()?.textContent).toContain("Stránku i její podstránky vidí jen lidé z pobočky Výcvik."));
  });

  it("creates a page, saves its title and blocks as they're written, and nests pages", async () => {
    const { snippets, as, mount } = setup(2);
    const web = mount();
    await until(() => expect(text()).toContain("Zatím žádné stránky. Vytvořte první."));
    await click(button("Nová stránka"));
    await until(() => expect(page()).toBeTruthy());
    const id = Number(page().dataset.pageView);
    expect(web.history.entries.at(-1)).toBe(`/snippets/${id}`);

    await type(byLabel("Název"), "Přivolání");
    // The empty first block: click into it and write; "- " makes a list.
    const field = () => page().querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => void byLabel("Text", page()).dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, button: 0 }) as unknown as Event));
    await until(() => expect(field()).toBeTruthy());
    await type(field(), "- ");
    await type(field(), "na dlouhé šňůře");
    await until(async () => {
      const saved = (await snippets.queries.list(as(2, 1), {})).find((p) => p.id === id)!;
      expect(saved.title).toEqual({ cs: "Přivolání" });
      expect(saved.content.cs!.map((b) => [b.type, b.text])).toEqual([["bullet", "na dlouhé šňůře"]]);
      expect(saved.body.cs).toBe("- na dlouhé šňůře");
    }, 3000);
    expect(text()).toContain("Uloženo");

    // A page inside it, from the tree.
    await click(await until(() => button("Nová stránka pod Přivolání")));
    await until(() => expect(Number(page().dataset.pageView)).not.toBe(id));
    const child = Number(page().dataset.pageView);
    await type(byLabel("Název"), "Chyby");
    await until(
      async () => expect((await snippets.queries.list(as(2, 1), {})).find((p) => p.id === child)).toMatchObject({ parentId: id, title: { cs: "Chyby" } }),
      3000,
    );
    await until(() => expect(page().textContent).toContain("Přivolání")); // in the breadcrumbs
  });

  it("writes together: others' blocks arrive while you type, both saves keep their blocks, and it shows who's where", async () => {
    const { snippets, as, mount } = setup(2, "/snippets/1");
    const plan = await snippets.commands.create(as(2, 1), {
      title: { cs: "Plán" },
      content: {
        cs: [
          { id: "a", type: "paragraph", text: "Úvod" },
          { id: "b", type: "paragraph", text: "Postup" },
        ],
      },
    });
    const web = mount();
    await until(() => expect(page()?.textContent).toContain("Postup"));
    const start = { version: plan.version, content: plan.content };

    // Jan starts writing in the first block.
    const block = (id: string) => page().querySelector<HTMLElement>(`[data-block="${id}"]`)!;
    await act(
      async () =>
        void block("a")
          .querySelector<HTMLElement>("[role=textbox]")!
          .dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, button: 0 }) as unknown as Event),
    );
    const field = () => page().querySelector<HTMLTextAreaElement>("textarea")!;
    await until(() => expect(field()).toBeTruthy());
    await type(field(), "Úvod a cíl");

    // Meanwhile Tereza, on the same page, writes in the second block and saves; Jan's screen hears of it.
    await snippets.commands.here(as(3, 1), { pageId: plan.id, blockId: "b" });
    await snippets.commands.update(as(3, 1), {
      id: plan.id,
      content: {
        cs: [
          { id: "a", type: "paragraph", text: "Úvod" },
          { id: "b", type: "paragraph", text: "Postup: krok 1" },
        ],
      },
      base: start,
    });
    await web.refresh();
    await until(() => expect(block("b").textContent).toContain("Postup: krok 1"));
    expect(field().value).toBe("Úvod a cíl");
    await until(() => expect(page().querySelector("[data-presence]")?.textContent).toContain("Také tu je:User 3"));
    await until(() => expect(block("b").querySelector("[data-mark]")?.textContent).toBe("User 3"));

    // Jan's save keeps Tereza's block.
    await until(async () => {
      const saved = (await snippets.queries.list(as(2, 1), {})).find((p) => p.id === plan.id)!;
      expect(saved.content.cs!.map((b) => b.text)).toEqual(["Úvod a cíl", "Postup: krok 1"]);
    }, 3000);
    // And Tereza sees Jan in the first block.
    expect(await snippets.queries.presence(as(3, 1), { pageId: plan.id })).toEqual([{ userId: 2, blockId: "a" }]);
  });

  it("shows pages inside, pages linking here, favourites and the archive", async () => {
    const { snippets, as, mount } = setup(2);
    const recall = await snippets.commands.create(as(2, 1), { title: { cs: "Přivolání" }, icon: "🐕", body: { cs: "Základ." } });
    const mistakes = await snippets.commands.create(as(2, 1), { title: { cs: "Chyby" }, parentId: recall.id });
    await snippets.commands.create(as(2, 1), {
      title: { cs: "Plán lekce" },
      content: { cs: [{ id: "x", type: "paragraph", text: `Nejdřív [[page:${recall.id}]].` }] },
    });
    const web = mount();
    web.open(`/snippets/${recall.id}`);
    await until(() => expect(page()).toBeTruthy());
    expect(page().querySelector('[aria-label="Stránky uvnitř"]')!.textContent).toContain("Chyby");
    expect(page().querySelector('[aria-label="Odkazují sem"]')!.textContent).toContain("Plán lekce");
    expect(tree(recall.id).textContent).toContain("Chyby"); // open: it's the current page's branch
    expect(tree(mistakes.id)).toBeTruthy();

    await click(button("Přidat do oblíbených", page()));
    await until(() => expect(document.querySelector('nav [aria-label="Oblíbené"]')?.textContent).toContain("Přivolání"));
    expect((await snippets.queries.list(as(2, 1), {})).find((p) => p.id === recall.id)!.favorite).toBe(true);

    // Radix menus open on pointer down or Enter.
    await act(
      async () =>
        void button("Možnosti stránky", page()).dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event),
    );
    const archive = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent === "Archivovat");
    await until(() => expect(archive()).toBeTruthy());
    await click(archive()!);
    await until(() => expect(page().textContent).toContain("Tahle stránka je archivovaná"));
    expect(
      (await snippets.queries.list(as(2, 1), { includeArchived: true }))
        .filter((p) => p.archived)
        .map((p) => p.id)
        .sort(),
    ).toEqual([recall.id, mistakes.id].sort());
    expect(page().querySelector<HTMLInputElement>('input[aria-label="Název"]')!.readOnly).toBe(true);
    await click(button("Obnovit", page()));
    await until(() => expect(page().textContent).not.toContain("Tahle stránka je archivovaná"));
  });

  it("finds pages by their text, accents or not", async () => {
    const { snippets, as, mount } = setup(2);
    await snippets.commands.create(as(2, 1), { title: { cs: "Přivolání" }, body: { cs: "Odměňte každý návrat." } });
    await snippets.commands.create(as(2, 1), { title: { cs: "Ceník" }, body: { cs: "Lekce stojí 450 Kč." } });
    mount();
    await until(() => expect(text()).toContain("Ceník"));
    await type(byLabel("Hledat ve stránkách"), "navrat");
    const results = () => document.querySelector('[aria-label="Výsledky hledání"]')!.textContent;
    await until(() => expect(results()).toContain("Přivolání"));
    expect(results()).not.toContain("Ceník");
  });

  it("lets only managers of the shared library change shared pages", async () => {
    const { snippets, as, mount } = setup(2);
    const shared = await snippets.commands.create(as(1, 1), { shared: true, title: { cs: "Sdílené" }, body: { cs: "Pro všechny" } });
    const web = mount();
    web.open(`/snippets/${shared.id}`);
    await until(() => expect(page()).toBeTruthy());
    expect(text()).toContain("Ve sdílené knihovně: měnit ji můžou jen ti, kdo ji spravují.");
    expect(page().querySelector<HTMLInputElement>('input[aria-label="Název"]')!.readOnly).toBe(true);
    expect(page().querySelector("textarea")).toBeNull();
    expect(document.querySelector('[aria-label="Nová stránka ve sdílené knihovně"]')).toBeNull();

    web.actAs(1);
    web.remount();
    await until(() => expect(document.querySelector('[aria-label="Nová stránka ve sdílené knihovně"]')).not.toBeNull());
    await until(() => expect(page().querySelector<HTMLInputElement>('input[aria-label="Název"]')!.readOnly).toBe(false));
  });
});

describe("SnippetPicker", () => {
  it("inserts the chosen snippet's text in the user's language, only of the tag asked for", async () => {
    const { snippets, as, mount } = setup(2, "/lessons/note");
    await snippets.commands.create(as(2, 1), { title: { cs: "Přivolání", en: "Recall" }, body: { cs: "přivolání", en: "recall" }, tags: ["topic"] });
    await snippets.commands.create(as(2, 1), { title: { en: "Only English" }, body: { en: "heel" }, tags: ["topic"] });
    await snippets.commands.create(as(2, 1), { title: { cs: "Odpověď" }, body: { cs: "děkujeme" }, tags: ["reply"] });
    mount();

    await click(button("Vložit text"));
    await until(() => expect(text()).toContain("Only English"));
    expect(text()).not.toContain("Odpověď");
    await click(byLabel("Vložit Přivolání"));
    expect(byLabel<HTMLTextAreaElement>("Poznámka").value).toBe("Dnes: přivolání");

    await click(button("Vložit text"));
    await type(byLabel("Hledat ve stránkách"), "only");
    await until(() => expect(text()).not.toContain("Přivolání"));
    await click(byLabel("Vložit Only English"));
    expect(byLabel<HTMLTextAreaElement>("Poznámka").value).toBe("Dnes: přivoláníheel");
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [snippetsWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
