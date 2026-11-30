import { createTestHost, testOrgOf } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { snippetsContract } from "./contract.js";
import { createSnippetsServer } from "./server.js";

// Only user 1 manages the shared library.
const authorize = async (caller: { userId: number }, action: string) => action !== "snippets:manageShared" || caller.userId === 1;

function setup() {
  const t = createTestHost([createSnippetsServer({ orgOf: testOrgOf })], { authorize: authorize as never });
  return { ...t, snippets: t.host.client(snippetsContract) };
}

describe("snippets", () => {
  it("keeps org libraries apart and shows the shared one to everyone", async () => {
    const { snippets, as } = setup();
    await snippets.commands.create(as(2, 1), { title: { cs: "Přivolání" }, body: { cs: "Pes přiběhne na zavolání." }, tags: ["recall"] });
    await snippets.commands.create(as(2, 2), { title: { en: "Other org" }, body: { en: "x" } });
    await snippets.commands.create(as(1, 1), { shared: true, title: { en: "Shared" }, body: { en: "For all" } });

    expect((await snippets.queries.list(as(3, 1), {})).map((s) => [s.title.cs ?? s.title.en, s.shared])).toEqual([["Přivolání", false], ["Shared", true]]);
    expect((await snippets.queries.list(as(3, 2), {})).map((s) => s.title.en)).toEqual(["Other org", "Shared"]);
    expect(await snippets.queries.list(as(3, 1), { tag: "recall" })).toHaveLength(1);
    expect(await snippets.queries.list(as(3, 1), { search: "zavolání" })).toHaveLength(1);
  });

  it("guards the shared library and moves snippets between libraries", async () => {
    const { snippets, as } = setup();
    await expect(snippets.commands.create(as(2, 1), { shared: true, title: { en: "x" }, body: { en: "x" } })).rejects.toThrow(/shared library/);
    const own = await snippets.commands.create(as(2, 1), { title: { en: "Mine" }, body: { en: "x" } });
    await expect(snippets.commands.move(as(2, 1), { id: own.id, shared: true })).rejects.toThrow(/manageShared/);
    await expect(snippets.commands.update(as(2, 2), { id: own.id, title: { en: "y" }, body: { en: "y" } })).rejects.toThrow(/no such snippet/);

    const moved = await snippets.commands.move(as(1, 1), { id: own.id, shared: true });
    expect(moved.shared).toBe(true);
    expect((await snippets.queries.list(as(3, 2), {})).map((s) => s.id)).toContain(own.id);
    await expect(snippets.commands.update(as(2, 1), { id: own.id, title: { en: "z" }, body: { en: "z" } })).rejects.toThrow(/shared library/);
  });

  it("archives instead of deleting, and validates translated text", async () => {
    const { snippets, as } = setup();
    const s = await snippets.commands.create(as(2, 1), { title: { cs: "A" }, body: { cs: "B" } });
    await snippets.commands.setArchived(as(2, 1), { id: s.id, archived: true });
    expect(await snippets.queries.list(as(2, 1), {})).toHaveLength(0);
    expect(await snippets.queries.list(as(2, 1), { includeArchived: true })).toHaveLength(1);
    await expect(snippets.commands.create(as(2, 1), { title: { cs: " " }, body: { cs: "B" } })).rejects.toThrow();
  });
});
