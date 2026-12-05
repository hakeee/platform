import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { notesContract } from "./contract.js";
import { createNotesServer } from "./server.js";

// Users 1 and 2 may see client 4; user 3 may not. User 1 manages all notes.
const authorize = async (caller: { userId: number }, action: string) => action !== "notes:manageAll" || caller.userId === 1;
const access = { client: (call: { userId: number }, ref: { id: string }) => ref.id === "4" && call.userId !== 3, entry: () => true };

let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

function setup() {
  const t = createTestHost([createNotesServer({ access }), coordinator], { authorize: authorize as never });
  return { ...t, notes: t.host.client(notesContract) };
}

describe("notes", () => {
  it("keeps private notes encrypted and readable only by their author", async () => {
    const { notes, as, unlock, lock, sqlite } = setup();
    unlock(2);
    const p = await notes.commands.addPrivate(as(2, 1), { target: "client:4", text: "Barks at men with hats" });
    expect(sqlite.prepare("SELECT text, ciphertext FROM notes_note").get()).toMatchObject({ text: null });
    lock(2);
    expect((await notes.queries.list(as(2, 1), { target: "client:4" })).map((n) => [n.visibility, n.text])).toEqual([["private", null]]);
    await expect(notes.queries.privateTexts(as(2, 1), { ids: [p.id] })).rejects.toThrow(/locked/);
    unlock(2);
    expect(await notes.queries.privateTexts(as(2, 1), { ids: [p.id] })).toEqual([{ id: p.id, text: "Barks at men with hats" }]);
    unlock(1);
    expect(await notes.queries.list(as(1, 1), { target: "client:4" })).toEqual([]);
    expect(await notes.queries.privateTexts(as(1, 1), { ids: [p.id] })).toEqual([]);
    await expect(notes.commands.update(as(2, 1), { id: p.id, visibility: "client" })).rejects.toThrow(/stay private/);
  });

  it("follows the app's access rules and the org", async () => {
    const { notes, as } = setup();
    await notes.commands.add(as(2, 1), { target: "client:4", visibility: "staff", text: "Shared" });
    await expect(notes.queries.list(as(3, 1), { target: "client:4" })).rejects.toThrow(/no such record/);
    await expect(notes.commands.add(as(2, 1), { target: "invoice:1", visibility: "staff", text: "x" })).rejects.toThrow(/no such record/);
    expect(await notes.queries.list(as(2, 2), { target: "client:4" })).toEqual([]);
  });

  it("gives an AI conversation the latest shared notes on a record, never private ones", async () => {
    const { notes, as, unlock } = setup();
    unlock(2);
    await notes.commands.addPrivate(as(2, 1), { target: "client:4", text: "Barks at men with hats" });
    await notes.commands.add(as(2, 1), { target: "client:4", visibility: "staff", text: "Recall 8 of 10." });
    await notes.commands.add(as(2, 1), { target: "client:4", visibility: "client", status: "draft", text: "Great progress!" });
    const [item, ...rest] = await notes.queries.context(as(1, 1), { refs: ["client:4", "client:5", "entry:1"], language: "en" });
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ ref: "client:4", title: "Notes", facts: {} });
    expect(item!.text.split("\n").map((l) => l.slice(10))).toEqual([" (draft): Great progress!", ": Recall 8 of 10."]);
    expect(await notes.queries.context(as(3, 1), { refs: ["client:4"], language: "cs" })).toEqual([]);
    expect(await notes.queries.context(as(1, 2), { refs: ["client:4"], language: "cs" })).toEqual([]);
  });

  it("tracks drafts, final client notes and sending for badges", async () => {
    const { notes, as } = setup();
    const draft = await notes.commands.add(as(2, 1), { target: "entry:88", visibility: "client", status: "draft", text: "Rex did well", authorShown: false });
    await expect(notes.commands.markSent(as(2, 1), { id: draft.id })).rejects.toThrow(/only final/);
    expect((await notes.queries.summaries(as(2, 1), { targets: ["entry:88", "entry:89"] }))).toEqual([
      { target: "entry:88", drafts: 1, final: 0, unsent: 0, sent: 0 },
      { target: "entry:89", drafts: 0, final: 0, unsent: 0, sent: 0 },
    ]);
    await notes.commands.update(as(2, 1), { id: draft.id, status: "final" });
    expect((await notes.queries.summaries(as(2, 1), { targets: ["entry:88"] }))[0]).toMatchObject({ final: 1, unsent: 1 });
    const sent = await notes.commands.markSent(as(2, 1), { id: draft.id });
    expect(sent.sentAt).not.toBeNull();
    expect((await notes.queries.summaries(as(2, 1), { targets: ["entry:88"] }))[0]).toMatchObject({ unsent: 0, sent: 1 });
    await expect(notes.commands.update(as(2, 1), { id: draft.id, text: "changed" })).rejects.toThrow(/already sent/);
  });

  it("lets only the author or a manager change shared notes, and erases by subject", async () => {
    const { notes, as, host } = setup();
    const n = await notes.commands.add(as(2, 1), { target: "client:4", visibility: "staff", text: "x" });
    await expect(notes.commands.remove(as(3, 1), { id: n.id })).rejects.toThrow(/no such note/);
    await notes.commands.add(as(2, 1), { target: "entry:5", visibility: "staff", text: "y" });
    expect(await notes.commands.remove(as(1, 1), { id: n.id })).toEqual({ removed: true });
    await notes.commands.add(as(2, 1), { target: "client:4", visibility: "staff", text: "z" });
    expect(await privacy.run("erase", as(1, 1), "client", 4)).toEqual([{ module: "notes", result: { removed: 1 } }]);
    // The author's account: shared notes stay without them.
    expect(await privacy.run("erase", as(1, 1), "user", 2)).toEqual([{ module: "notes", result: { removed: 0, anonymized: 1 } }]);
    expect((await notes.queries.list(as(1, 1), { target: "entry:5" }))[0]).toMatchObject({ authorId: null, authorShown: false });
    void host;
  });
});
