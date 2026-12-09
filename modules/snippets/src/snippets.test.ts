import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { blocksToText, linkedPages, listNumbers, mergeBlocks, mergeContent, sameContent, textToBlocks, type Block } from "./blocks.js";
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

describe("private pages", () => {
  it("are seen and changed by their owner only, with their subpages, and leave the team's search and AI alone", async () => {
    const { snippets, as } = setup();
    const mine = await snippets.commands.create(as(2, 1), { private: true, title: { en: "My drafts" }, body: { en: "Secret recall plan" } });
    expect(mine).toMatchObject({ private: true, shared: false });
    const sub = await snippets.commands.create(as(2, 1), { parentId: mine.id, title: { en: "Ideas" } });
    expect(sub.private).toBe(true);
    await snippets.commands.create(as(3, 1), { title: { en: "Team page" }, body: { en: "Team recall plan" } });

    expect((await snippets.queries.list(as(2, 1), {})).map((s) => s.title.en)).toEqual(["My drafts", "Ideas", "Team page"]);
    expect((await snippets.queries.list(as(3, 1), {})).map((s) => s.title.en)).toEqual(["Team page"]);
    await expect(snippets.commands.update(as(3, 1), { id: mine.id, title: { en: "x" } })).rejects.toThrow(/no such page/);
    expect((await snippets.queries.knowledge(as(3, 1), { query: "recall plan", language: "en" })).map((p) => p.title)).toEqual(["Team page"]);
    expect((await snippets.queries.knowledge(as(2, 1), { query: "secret recall", language: "en" }))[0]!.title).toBe("My drafts");
    expect(await snippets.queries.lookup(as(3, 1), { query: "drafts" })).toEqual([]);
    // The same person in another org doesn't see them either.
    expect(await snippets.queries.list(as(2, 2), {})).toEqual([]);
  });

  it("go with their owner; the team's pages they wrote stay", async () => {
    // biome-ignore lint: any contract
    let privacy!: ServerContext<any, any, any>["privacy"];
    const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });
    const t = createTestHost([createSnippetsServer({}), coordinator], { authorize: authorize as never });
    const snippets = t.host.client(snippetsContract);
    await snippets.commands.create(t.as(2, 1), { private: true, title: { en: "Diary" }, body: { en: "Dear diary" } });
    await snippets.commands.create(t.as(2, 1), { title: { en: "Handbook" } });
    expect(await privacy.run("export", t.as(1), "user", 2)).toMatchObject([{ module: "snippets", result: { privatePages: [{ title: { en: "Diary" } }] } }]);
    expect(await privacy.run("erase", t.as(1), "user", 2)).toEqual([{ module: "snippets", result: { removed: 1, anonymized: 2 } }]);
    expect((await snippets.queries.list(t.as(3, 1), {})).map((s) => [s.title.en, s.createdBy])).toEqual([["Handbook", null]]);
  });

  it("go private only when the caller wrote them, and back to the team", async () => {
    const { snippets, as } = setup();
    const page = await snippets.commands.create(as(2, 1), { title: { en: "Plan" } });
    await snippets.commands.create(as(3, 1), { parentId: page.id, title: { en: "Tereza's part" } });
    await expect(snippets.commands.setPrivate(as(2, 1), { id: page.id, private: true })).rejects.toThrow(/only pages you wrote/);

    const solo = await snippets.commands.create(as(2, 1), { title: { en: "Solo" } });
    const child = await snippets.commands.create(as(2, 1), { parentId: solo.id, title: { en: "Solo child" } });
    await snippets.commands.setFavorite(as(3, 1), { id: solo.id, favorite: true });
    expect((await snippets.commands.setPrivate(as(2, 1), { id: solo.id, private: true })).private).toBe(true);
    expect((await snippets.queries.list(as(2, 1), {})).find((s) => s.id === child.id)!.private).toBe(true);
    expect((await snippets.queries.list(as(3, 1), {})).map((s) => s.title.en)).toEqual(["Plan", "Tereza's part"]);
    await expect(snippets.commands.place(as(2, 1), { id: solo.id, parentId: page.id, index: 0 })).rejects.toThrow(/same library/);
    await expect(snippets.commands.move(as(1, 1), { id: solo.id, shared: true })).rejects.toThrow(/no such page/);

    // A subpage made private on its own goes to the top of the private pages.
    const nested = await snippets.commands.create(as(2, 1), { parentId: page.id, title: { en: "Nested" } });
    expect(await snippets.commands.setPrivate(as(2, 1), { id: nested.id, private: true })).toMatchObject({ private: true, parentId: null });

    expect((await snippets.commands.setPrivate(as(2, 1), { id: solo.id, private: false })).private).toBe(false);
    expect((await snippets.queries.list(as(3, 1), {})).map((s) => s.title.en)).toContain("Solo child");
  });
});

describe("search by meaning", () => {
  // A stand-in model: words of one meaning (in either language) share a slot.
  const MEANINGS = [
    ["recall", "přivolání", "přivolat", "come"],
    ["leash", "šňůra", "šňůře", "lead"],
    ["price", "ceník", "cost", "kolik"],
  ];
  const fold = (w: string) =>
    w
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "");
  const slotOf = (w: string) => {
    const i = MEANINGS.findIndex((m) => m.some((x) => fold(x) === fold(w)));
    return i >= 0 ? i : 3 + ([...fold(w)].reduce((h, c) => h * 31 + c.charCodeAt(0), 7) % 61);
  };
  function model(options: { failing?: () => boolean } = {}) {
    const calls: number[] = [];
    return {
      calls,
      embedder: {
        model: "test-64",
        async embed(texts: readonly string[]) {
          if (options.failing?.()) throw new Error("model away");
          calls.push(texts.length);
          return texts.map((t) => {
            const v = new Array<number>(64).fill(0);
            // Words that carry a meaning weigh most, as in a real model.
            for (const w of t.match(/[\p{L}]{3,}/gu) ?? []) v[slotOf(w)]! += slotOf(w) < 3 ? 1 : 0.2;
            return v;
          });
        },
      },
    };
  }

  it("finds a page that says it in other words or another language, and keeps the vectors", async () => {
    const m = model();
    const t = createTestHost([createSnippetsServer({ embedder: m.embedder })], { authorize: authorize as never });
    const snippets = t.host.client(snippetsContract);
    const recall = await snippets.commands.create(t.as(2, 1), { title: { cs: "Přivolání" }, body: { cs: "Pes přiběhne, když ho zavoláte jménem." } });
    await snippets.commands.create(t.as(2, 1), { title: { cs: "Ceník" }, body: { cs: "Lekce stojí 500 Kč." } });

    // By words, an English question shares nothing with the Czech page.
    const plain = createTestHost([createSnippetsServer({})], { authorize: authorize as never });
    await plain.host
      .client(snippetsContract)
      .commands.create(plain.as(2, 1), { title: { cs: "Přivolání" }, body: { cs: "Pes přiběhne, když ho zavoláte jménem." } });
    expect(await plain.host.client(snippetsContract).queries.knowledge(plain.as(3, 1), { query: "How do I teach a recall?", language: "cs" })).toEqual([]);

    const found = await snippets.queries.knowledge(t.as(3, 1), { query: "How do I teach a recall?", language: "cs" });
    expect(found.map((p) => p.title)).toEqual(["Přivolání"]);
    expect(m.calls).toEqual([3]); // the question and both pages' sections
    expect(t.sqlite.prepare("SELECT count(*) AS n FROM snippets_embedding").get()).toEqual({ n: 2 });

    // Next time only the question is embedded; an exact word still counts.
    expect((await snippets.queries.knowledge(t.as(3, 1), { query: "Kolik stojí lekce?", language: "cs" }))[0]!.title).toBe("Ceník");
    expect(m.calls).toEqual([3, 1]);

    // A changed page is embedded again.
    await snippets.commands.update(t.as(2, 1), { id: recall.id, title: { cs: "Přivolání" }, body: { cs: "Na dlouhé šňůře pes přiběhne." } });
    expect(t.sqlite.prepare("SELECT count(*) AS n FROM snippets_embedding WHERE snippet_id = ?").get(recall.id)).toEqual({ n: 0 });
    expect((await snippets.queries.knowledge(t.as(3, 1), { query: "come on a long lead", language: "cs" }))[0]!.title).toBe("Přivolání");
    expect(m.calls).toEqual([3, 1, 2]);
  });

  it("searches by words while the model is away, and embeds the rest after a search", async () => {
    let away = true;
    const m = model({ failing: () => away });
    const t = createTestHost([createSnippetsServer({ embedder: m.embedder, embedBatch: 1 })], { authorize: authorize as never });
    const snippets = t.host.client(snippetsContract);
    await snippets.commands.create(t.as(2, 1), { title: { cs: "Přivolání" }, body: { cs: "Přivolání na šňůře." } });
    await snippets.commands.create(t.as(2, 1), { title: { cs: "Ceník" }, body: { cs: "Lekce stojí 500 Kč." } });
    await snippets.commands.create(t.as(2, 1), { title: { cs: "Rozvrh" }, body: { cs: "Pondělí a středa." } });
    expect((await snippets.queries.knowledge(t.as(3, 1), { query: "přivolání", language: "cs" })).map((p) => p.title)).toEqual(["Přivolání"]);
    expect(await snippets.queries.knowledge(t.as(3, 1), { query: "recall", language: "cs" })).toEqual([]);

    away = false;
    expect((await snippets.queries.knowledge(t.as(3, 1), { query: "recall", language: "cs" })).length).toBeLessThanOrEqual(1);
    // One section was embedded with the question; the other two follow, one at a time.
    await new Promise((r) => setTimeout(r, 20));
    expect(m.calls).toEqual([2, 1, 1]);
    expect(t.sqlite.prepare("SELECT count(*) AS n FROM snippets_embedding").get()).toEqual({ n: 3 });
    expect((await snippets.queries.knowledge(t.as(3, 1), { query: "recall", language: "cs" })).map((p) => p.title)).toEqual(["Přivolání"]);
  });
});

describe("division pages", () => {
  // Training (1) and Seminars (2); user 2 works in Training, user 3 in Seminars, user 1 in the whole org.
  const DIVISIONS = [
    { id: 1, name: { en: "Training", cs: "Výcvik" } },
    { id: 2, name: { en: "Seminars", cs: "Semináře" } },
  ];
  const WORKS_IN: Record<number, number[] | null> = { 1: null, 2: [1], 3: [2] };
  function setupDivisions() {
    const t = createTestHost(
      [
        createSnippetsServer({
          divisions: {
            list: (_call, language) => DIVISIONS.map((d) => ({ id: d.id, name: language === "cs" ? d.name.cs : d.name.en })),
            mine: (call) => (call.userId in WORKS_IN ? WORKS_IN[call.userId]! : []),
          },
        }),
      ],
      { authorize: authorize as never },
    );
    return { ...t, snippets: t.host.client(snippetsContract) };
  }
  const titles = async (snippets: ReturnType<typeof setupDivisions>["snippets"], as: ReturnType<typeof setupDivisions>["as"], user: number) =>
    (await snippets.queries.list(as(user, 1), {})).map((s) => s.title.en).sort();

  it("shows a division's pages, with their subpages, only to the people working in it", async () => {
    const { snippets, as } = setupDivisions();
    expect(await snippets.queries.divisions(as(2, 1), { language: "cs" })).toEqual([
      { id: 1, name: "Výcvik", mine: true },
      { id: 2, name: "Semináře", mine: false },
    ]);
    const plan = await snippets.commands.create(as(2, 1), { title: { en: "Training plan" }, body: { en: "Recall on Mondays." }, divisionId: 1 });
    const week = await snippets.commands.create(as(2, 1), { title: { en: "Week 1" }, body: { en: "Recall basics." }, parentId: plan.id });
    await snippets.commands.create(as(2, 1), { title: { en: "Everyone" }, body: { en: "Recall for all." } });
    expect(week.divisionId).toBe(1);

    expect(await titles(snippets, as, 2)).toEqual(["Everyone", "Training plan", "Week 1"]);
    expect(await titles(snippets, as, 3)).toEqual(["Everyone"]);
    expect(await titles(snippets, as, 1)).toEqual(["Everyone", "Training plan", "Week 1"]);
    await expect(snippets.queries.knowledge(as(3, 1), { query: "recall", language: "en" })).resolves.toHaveLength(1);
    expect(await snippets.queries.lookup(as(3, 1), { query: "plan" })).toEqual([]);
    await expect(snippets.commands.update(as(3, 1), { id: plan.id, title: { en: "Mine now" } })).rejects.toThrow(/no such page/);

    // Only for a division of the org you work in.
    await expect(snippets.commands.create(as(3, 1), { title: { en: "x" }, divisionId: 1 })).rejects.toThrow(/division you work in/);
    await expect(snippets.commands.create(as(2, 1), { title: { en: "x" }, divisionId: 9 })).rejects.toThrow(/no such division/);
    await expect(snippets.commands.create(as(2, 1), { title: { en: "x" }, divisionId: 1, private: true })).rejects.toThrow(/org's pages/);
  });

  it("moves pages between divisions with their subpages, and out of them", async () => {
    const { snippets, as } = setupDivisions();
    const plan = await snippets.commands.create(as(1, 1), { title: { en: "Plan" }, divisionId: 1 });
    const week = await snippets.commands.create(as(1, 1), { title: { en: "Week" }, parentId: plan.id });
    await expect(snippets.commands.setDivision(as(2, 1), { id: plan.id, divisionId: 2 })).rejects.toThrow(/division you work in/);

    expect((await snippets.commands.setDivision(as(1, 1), { id: plan.id, divisionId: 2 })).divisionId).toBe(2);
    expect(await titles(snippets, as, 3)).toEqual(["Plan", "Week"]);
    expect(await titles(snippets, as, 2)).toEqual([]);

    // A subpage kept for another division leaves its page.
    const moved = await snippets.commands.setDivision(as(1, 1), { id: week.id, divisionId: 1 });
    expect([moved.parentId, moved.divisionId]).toEqual([null, 1]);
    // Placed under a page, it joins that page's division.
    expect((await snippets.commands.place(as(1, 1), { id: week.id, parentId: plan.id, index: 0 })).divisionId).toBe(2);

    // The whole org again; the shared library and private pages have no divisions.
    expect((await snippets.commands.setDivision(as(1, 1), { id: plan.id, divisionId: null })).divisionId).toBeNull();
    expect(await titles(snippets, as, 2)).toEqual(["Plan", "Week"]);
    await snippets.commands.setDivision(as(1, 1), { id: plan.id, divisionId: 2 });
    expect((await snippets.commands.move(as(1, 1), { id: plan.id, shared: true })).divisionId).toBeNull();
    const shared = (await snippets.queries.list(as(2, 1), {})).find((s) => s.id === plan.id)!;
    await expect(snippets.commands.setDivision(as(1, 1), { id: shared.id, divisionId: 1 })).rejects.toThrow(/org's pages/);
  });
});

describe("editing together", () => {
  const p = (id: string, text: string, extra: Partial<Block> = {}): Block => ({ id, type: "paragraph", text, ...extra });

  it("merges two people's edits block by block", () => {
    const base = [p("a", "Intro"), p("b", "Steps"), p("c", "Notes")];
    // I change a and add x after it; they change c, remove b and add y at the end.
    const mine = [p("a", "Intro, longer"), p("x", "Mine"), p("b", "Steps"), p("c", "Notes")];
    const theirs = [p("a", "Intro"), p("c", "Notes, theirs"), p("y", "Theirs")];
    expect(mergeBlocks(base, mine, theirs).map((b) => `${b.id}:${b.text}`)).toEqual(["a:Intro, longer", "x:Mine", "c:Notes, theirs", "y:Theirs"]);

    // Both changed one block: each field from the side that changed it, mine where both did.
    const todo = [p("t", "Buy food", { type: "todo" })];
    expect(mergeBlocks(todo, [p("t", "Buy dog food", { type: "todo" })], [p("t", "Buy food", { type: "todo", checked: true })])).toEqual([
      { id: "t", type: "todo", text: "Buy dog food", checked: true },
    ]);
    expect(mergeBlocks(todo, [p("t", "Mine", { type: "todo" })], [p("t", "Theirs", { type: "todo" })])[0]!.text).toBe("Mine");

    // Removed on one side but changed on the other: kept, where the other side had it.
    expect(mergeBlocks(base, [p("a", "Intro"), p("c", "Notes")], [p("a", "Intro"), p("b", "Steps, changed"), p("c", "Notes")]).map((b) => b.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(mergeBlocks(base, [p("a", "Intro"), p("b", "Steps"), p("c", "Notes")], [p("a", "Intro"), p("c", "Notes")]).map((b) => b.id)).toEqual(["a", "c"]);

    const merged = mergeContent({ cs: base }, { cs: mine, en: [p("e", "Hello")] }, { cs: theirs });
    expect(Object.keys(merged)).toEqual(["cs", "en"]);
    expect(sameContent(merged, { en: [p("e", "Hello")], cs: merged.cs! })).toBe(true);
    expect(sameContent({ cs: base }, { cs: mine })).toBe(false);
  });

  it("merges a save made from an older version with what others saved since", async () => {
    const { snippets, as } = setup();
    const page = await snippets.commands.create(as(2, 1), { title: { cs: "Plán" }, content: { cs: [p("a", "Úvod"), p("b", "Postup")] } });
    const start = { version: page.version, content: page.content };
    // Tereza saves first; Jan's save starts from the same version.
    const hers = await snippets.commands.update(as(3, 1), { id: page.id, content: { cs: [p("a", "Úvod"), p("b", "Postup: krok 1")] }, base: start });
    expect(hers.version).toBe(page.version + 1);
    const his = await snippets.commands.update(as(2, 1), { id: page.id, content: { cs: [p("a", "Úvod a cíl"), p("b", "Postup")] }, base: start });
    expect(his.content.cs!.map((b) => b.text)).toEqual(["Úvod a cíl", "Postup: krok 1"]);
    expect(his.version).toBe(page.version + 2);
    expect(his.body.cs).toContain("Postup: krok 1");
    // Without a base, a save replaces the content as before.
    expect((await snippets.commands.update(as(2, 1), { id: page.id, content: { cs: [p("z", "Nové")] } })).content.cs!.map((b) => b.id)).toEqual(["z"]);
  });

  it("tells who is on a page and where, and that they left", async () => {
    const heard: number[] = [];
    const listener = defineServerModule({
      id: "listener",
      requires: [snippetsContract],
      setup: (ctx) => ctx.on(snippetsContract, "presence", (_c, e) => void heard.push(e.pageId)),
    });
    const t = createTestHost([createSnippetsServer({}), listener], { authorize: authorize as never });
    const snippets = t.host.client(snippetsContract);
    const page = await snippets.commands.create(t.as(2, 1), { title: { cs: "Plán" } });
    await snippets.commands.here(t.as(2, 1), { pageId: page.id, blockId: null });
    await snippets.commands.here(t.as(3, 1), { pageId: page.id, blockId: "b1" });
    await snippets.commands.here(t.as(3, 1), { pageId: page.id, blockId: "b1" }); // a heartbeat: nobody's told
    expect(heard).toEqual([page.id, page.id]);
    expect(await snippets.queries.presence(t.as(2, 1), { pageId: page.id })).toEqual([{ userId: 3, blockId: "b1" }]);
    expect(await snippets.queries.presence(t.as(3, 1), { pageId: page.id })).toEqual([{ userId: 2, blockId: null }]);
    await snippets.commands.here(t.as(3, 1), { pageId: page.id, blockId: null, away: true });
    expect(await snippets.queries.presence(t.as(2, 1), { pageId: page.id })).toEqual([]);
    expect(heard).toHaveLength(3);
    // Only on pages they may see.
    await expect(snippets.commands.here(t.as(3, 2), { pageId: page.id, blockId: null })).rejects.toThrow(/no such page/);
  });
});
