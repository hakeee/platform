import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { blocksToText, linkedPages, listNumbers, textToBlocks, type Block } from "./blocks.js";
import { snippetsContract } from "./contract.js";
import { createSnippetsServer } from "./server.js";

// Only user 1 manages the shared library.
const authorize = async (caller: { userId: number }, action: string) => action !== "snippets:manageShared" || caller.userId === 1;

function setup() {
  const t = createTestHost([createSnippetsServer({})], { authorize: authorize as never });
  return { ...t, snippets: t.host.client(snippetsContract) };
}

describe("snippets", () => {
  it("keeps org libraries apart and shows the shared one to everyone", async () => {
    const { snippets, as } = setup();
    await snippets.commands.create(as(2, 1), { title: { cs: "Přivolání" }, body: { cs: "Pes přiběhne na zavolání." }, tags: ["recall"] });
    await snippets.commands.create(as(2, 2), { title: { en: "Other org" }, body: { en: "x" } });
    await snippets.commands.create(as(1, 1), { shared: true, title: { en: "Shared" }, body: { en: "For all" } });

    expect((await snippets.queries.list(as(3, 1), {})).map((s) => [s.title.cs ?? s.title.en, s.shared])).toEqual([
      ["Přivolání", false],
      ["Shared", true],
    ]);
    expect((await snippets.queries.list(as(3, 2), {})).map((s) => s.title.en)).toEqual(["Other org", "Shared"]);
    expect(await snippets.queries.list(as(3, 1), { tag: "recall" })).toHaveLength(1);
    expect(await snippets.queries.list(as(3, 1), { search: "zavolání" })).toHaveLength(1);
  });

  it("guards the shared library and moves snippets between libraries", async () => {
    const { snippets, as } = setup();
    await expect(snippets.commands.create(as(2, 1), { shared: true, title: { en: "x" }, body: { en: "x" } })).rejects.toThrow(/shared library/);
    const own = await snippets.commands.create(as(2, 1), { title: { en: "Mine" }, body: { en: "x" } });
    await expect(snippets.commands.move(as(2, 1), { id: own.id, shared: true })).rejects.toThrow(/manageShared/);
    await expect(snippets.commands.update(as(2, 2), { id: own.id, title: { en: "y" }, body: { en: "y" } })).rejects.toThrow(/no such page/);

    const moved = await snippets.commands.move(as(1, 1), { id: own.id, shared: true });
    expect(moved.shared).toBe(true);
    expect((await snippets.queries.list(as(3, 2), {})).map((s) => s.id)).toContain(own.id);
    await expect(snippets.commands.update(as(2, 1), { id: own.id, title: { en: "z" }, body: { en: "z" } })).rejects.toThrow(/shared library/);
  });

  it("archives pages with their subpages instead of deleting, and validates translated text", async () => {
    const { snippets, as } = setup();
    const s = await snippets.commands.create(as(2, 1), { title: { cs: "A" }, body: { cs: "B" } });
    const sub = await snippets.commands.create(as(2, 1), { parentId: s.id, title: { cs: "Pod" } });
    await snippets.commands.setArchived(as(2, 1), { id: s.id, archived: true });
    expect(await snippets.queries.list(as(2, 1), {})).toHaveLength(0);
    expect(await snippets.queries.list(as(2, 1), { includeArchived: true })).toHaveLength(2);
    // Restoring the subpage alone brings it back at the top.
    expect(await snippets.commands.setArchived(as(2, 1), { id: sub.id, archived: false })).toMatchObject({ archived: false, parentId: null });
    await expect(snippets.commands.create(as(2, 1), { title: { cs: "x" }, body: { cs: " " } })).rejects.toThrow();
  });

  it("keeps pages as blocks with their text alongside, and old snippets as blocks too", async () => {
    const { snippets, as } = setup();
    const old = await snippets.commands.create(as(2, 1), { title: { en: "Reply" }, body: { en: "Thanks!\nWe'll call.\n\n- one\n- two" } });
    expect(old.content.en!.map((b) => [b.type, b.text])).toEqual([
      ["paragraph", "Thanks!\nWe'll call."],
      ["bullet", "one"],
      ["bullet", "two"],
    ]);

    const content: Block[] = [
      { id: "a", type: "heading1", text: "Recall" },
      { id: "b", type: "paragraph", text: "Start **indoors**, see [[page:" + old.id + "]]." },
      { id: "c", type: "todo", text: "Treats", checked: true },
      { id: "d", type: "numbered", text: "Call" },
      { id: "e", type: "bullet", text: "Once", indent: 1 },
      { id: "f", type: "numbered", text: "Reward" },
    ];
    const page = await snippets.commands.create(as(2, 1), { title: { en: "Recall" }, content: { en: content }, icon: "🐕" });
    expect(page.body.en).toBe("Recall\n\nStart indoors, see Reply.\n☑ Treats\n1. Call\n  - Once\n2. Reward");
    expect(page.icon).toBe("🐕");
    // Saving as people type: only what changed.
    const renamed = await snippets.commands.update(as(2, 1), { id: page.id, title: { en: "Recall basics" } });
    expect(renamed.content.en).toEqual(content);
    expect(renamed.updatedBy).toBe(2);
  });

  it("nests, orders and duplicates pages, never under themselves, and keeps favourites per person", async () => {
    const { snippets, as } = setup();
    const a = await snippets.commands.create(as(2, 1), { title: { en: "A" } });
    const b = await snippets.commands.create(as(2, 1), { title: { en: "B" } });
    const c = await snippets.commands.create(as(2, 1), { title: { en: "C" }, parentId: a.id });
    expect([a.sort, b.sort, c.sort]).toEqual([0, 1, 0]);

    await snippets.commands.place(as(2, 1), { id: b.id, parentId: a.id, index: 0 });
    const tree = async () =>
      (await snippets.queries.list(as(2, 1), {})).map((s) => [s.title.en, s.parentId === null ? null : s.parentId === a.id ? "A" : s.parentId, s.sort]);
    expect(await tree()).toEqual([
      ["A", null, 0],
      ["B", "A", 0],
      ["C", "A", 1],
    ]);
    await expect(snippets.commands.place(as(2, 1), { id: a.id, parentId: b.id, index: 0 })).rejects.toThrow(/under itself/);
    const shared = await snippets.commands.create(as(1, 1), { shared: true, title: { en: "S" } });
    await expect(snippets.commands.place(as(2, 1), { id: b.id, parentId: shared.id, index: 0 })).rejects.toThrow(/same library/);

    const copy = await snippets.commands.duplicate(as(2, 1), { id: b.id });
    expect(copy).toMatchObject({ parentId: a.id, sort: 1, title: { en: "B" } });

    await snippets.commands.setFavorite(as(2, 1), { id: c.id, favorite: true });
    expect((await snippets.queries.list(as(2, 1), {})).filter((s) => s.favorite).map((s) => s.id)).toEqual([c.id]);
    expect((await snippets.queries.list(as(3, 1), {})).filter((s) => s.favorite)).toEqual([]);

    // Into the shared library with its subpages.
    await snippets.commands.move(as(1, 1), { id: a.id, shared: true });
    expect((await snippets.queries.list(as(3, 2), {})).map((s) => s.title.en).sort()).toEqual(["A", "B", "B", "C", "S"]);
  });

  it("finds the sections that answer a question, only in what the caller sees", async () => {
    const { snippets, as } = setup();
    await snippets.commands.create(as(2, 1), {
      title: { cs: "Přivolání" },
      tags: ["topic"],
      content: {
        cs: [
          { id: "1", type: "paragraph", text: "Základ pro každého psa." },
          { id: "2", type: "heading2", text: "Na dlouhé šňůře" },
          { id: "3", type: "paragraph", text: "Přivolávejte na šňůře, odměňte každý návrat pamlskem." },
          { id: "4", type: "heading2", text: "Chyby" },
          { id: "5", type: "paragraph", text: "Nevolejte psa, když ho jdete potrestat." },
        ],
      },
    });
    await snippets.commands.create(as(2, 1), { title: { cs: "Ceník" }, body: { cs: "Lekce stojí 450 Kč." } });
    await snippets.commands.create(as(2, 2), { title: { cs: "Jiná firma" }, body: { cs: "Přivolání na šňůře podle nás." } });

    const found = await snippets.queries.knowledge(as(3, 1), { query: "Jak trénovat přivolání na šňůře?", language: "cs" });
    expect(found[0]).toMatchObject({ title: "Přivolání", heading: "Na dlouhé šňůře" });
    expect(found[0]!.ref).toMatch(/^snippet:\d+$/);
    expect(found.map((p) => p.title)).not.toContain("Jiná firma");
    expect(await snippets.queries.knowledge(as(3, 1), { query: "přivolání", language: "cs", tags: ["nope"] })).toEqual([]);
    // In English it falls back to the Czech text; by hand-picked pages it returns them whole.
    expect((await snippets.queries.knowledge(as(3, 1), { query: "přivolání", language: "en" }))[0]!.title).toBe("Přivolání");
    const picked = await snippets.queries.knowledge(as(3, 1), { query: "", language: "cs", refs: [found[0]!.ref] });
    expect(picked.map((p) => p.heading)).toEqual([null, "Na dlouhé šňůře", "Chyby"]);
  });
});

describe("blocks", () => {
  it("reads markdown-ish text into blocks and back", () => {
    const blocks = textToBlocks("# Plan\n\nIntro line\nsecond line\n- [ ] buy treats\n  - nested\n1. one\n2. two\n> quote\n---\n```\ncode()\n```");
    expect(blocks.map((b) => [b.type, b.text, b.indent ?? 0])).toEqual([
      ["heading1", "Plan", 0],
      ["paragraph", "Intro line\nsecond line", 0],
      ["todo", "buy treats", 0],
      ["bullet", "nested", 1],
      ["numbered", "one", 0],
      ["numbered", "two", 0],
      ["quote", "quote", 0],
      ["divider", "", 0],
      ["code", "code()", 0],
    ]);
    expect(blocksToText(blocks)).toBe("Plan\n\nIntro line\nsecond line\n☐ buy treats\n  - nested\n1. one\n2. two\n> quote\n\n———\n\ncode()");
    expect(listNumbers([{ type: "numbered" }, { type: "bullet", indent: 1 }, { type: "numbered" }, { type: "paragraph" }, { type: "numbered" }])).toEqual([
      1, 0, 2, 0, 1,
    ]);
    expect(
      linkedPages([
        { id: "x", type: "paragraph", text: "see [[page:4]] and [[page:9]]" },
        { id: "y", type: "page", text: "", pageId: 7 },
      ]).sort(),
    ).toEqual([4, 7, 9]);
  });
});

describe("snippets for rules and AI", () => {
  it("announces new and changed pages, creates pages, and gives AI a page's text", async () => {
    const { snippets, as } = setup();
    const page = await snippets.commands.create(as(2, 1), { title: { en: "Hall rules" }, body: { en: "Shoes off.\n\nNo food." }, tags: ["hall"] });
    const catalog = await snippets.queries.automation(as(2, 1), { language: "en" });
    expect(catalog.triggers.map((t) => [t.key, t.idFrom])).toEqual([
      ["created", ["pageId"]],
      ["updated", ["pageId", "day"]],
    ]);
    const { result } = await snippets.commands.automate(as(2, 1), {
      action: "create",
      params: { title: "Minutes 2026-12-07", text: "Decided: new mats.", tags: "minutes, board" },
      payload: {},
      language: "cs",
      ruleId: 1,
    });
    const created = (await snippets.queries.list(as(2, 1), { tag: "minutes" }))[0]!;
    expect(result).toEqual({ ref: `snippet:${created.id}`, pageId: created.id });
    expect(created).toMatchObject({ title: { cs: "Minutes 2026-12-07" }, tags: ["minutes", "board"] });

    const [item] = await snippets.queries.context(as(3, 1), { refs: [`snippet:${page.id}`], language: "en" });
    expect(item).toMatchObject({ title: "Hall rules", facts: { tags: "hall" } });
    expect(item!.text).toContain("Shoes off.");
    expect((await snippets.queries.context(as(3, 1), { query: "hall", language: "en" })).map((i) => i.ref)).toEqual([`snippet:${page.id}`]);
    expect(await snippets.queries.context(as(3, 2), { refs: [`snippet:${page.id}`], language: "en" })).toEqual([]);
  });
});
