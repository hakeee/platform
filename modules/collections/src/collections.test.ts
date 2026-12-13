import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { collectionsContract } from "./contract.js";
import { createCollectionsServer } from "./server.js";

let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

const climbing = {
  name: "Climbing log",
  fields: [
    { key: "route", label: "Route", kind: "text" as const, required: true },
    { key: "grade", label: "Grade", kind: "choice" as const, choices: ["5a", "5b", "6a"] },
    { key: "sent", label: "Sent it", kind: "yesNo" as const },
  ],
};

function setup() {
  let clock = Date.parse("2026-12-10T18:00:00Z");
  const t = createTestHost([createCollectionsServer({ now: () => clock }), coordinator]);
  [1, 2].forEach(t.unlock);
  return { ...t, c: t.host.client(collectionsContract), me: t.as(1, 1), tick: (days: number) => (clock += days * 86_400_000) };
}

describe("collections", () => {
  it("makes a list with fields as data, and keeps entries checked and encrypted", async () => {
    const { c, me, sqlite } = setup();
    const log = await c.commands.create(me, climbing);
    expect(log).toMatchObject({ name: "Climbing log", entries: 0, lastAddedAt: null });
    const e = await c.commands.add(me, { collectionId: log.id, values: { route: " Black Slab ", grade: "6a", sent: true, extra: "dropped" } });
    expect(e.values).toEqual({ route: "Black Slab", grade: "6a", sent: true });
    await expect(c.commands.add(me, { collectionId: log.id, values: { grade: "9z" } })).rejects.toThrow(/route \(required\), grade \(invalid\)/);
    await expect(c.commands.add(me, { collectionId: log.id, values: {} })).rejects.toThrow(/route \(required\)/);
    expect(JSON.stringify(sqlite.prepare("SELECT * FROM collections_entry").all())).not.toContain("Black Slab");
    expect(await c.queries.get(me, { id: log.id })).toMatchObject({ entries: 1, lastAddedAt: "2026-12-10T18:00:00.000Z" });

    const edited = await c.commands.edit(me, { id: e.id, values: { route: "Black Slab", grade: "5b" } });
    expect(edited.values).toEqual({ route: "Black Slab", grade: "5b" });
    expect((await c.queries.entries(me, { collectionId: log.id })).map((x) => x.values.grade)).toEqual(["5b"]);
  });

  it("is the owner's alone: other people, other orgs and a locked vault see no entries", async () => {
    const { c, me, as, lock } = setup();
    const log = await c.commands.create(me, climbing);
    await c.commands.add(me, { collectionId: log.id, values: { route: "A" } });
    expect(await c.queries.list(as(2, 1), {})).toEqual([]);
    await expect(c.queries.entries(as(2, 1), { collectionId: log.id })).rejects.toThrow(/no such collection/);
    await expect(c.commands.add(as(2, 1), { collectionId: log.id, values: { route: "B" } })).rejects.toThrow(/no such collection/);
    expect(await c.queries.list(as(1, 2), {})).toEqual([]);
    expect(await c.queries.labels(as(2, 1), { ids: [log.id] })).toEqual([{ id: log.id, label: null }]);
    lock(1);
    // Named and counted while locked; the entries need the vault.
    expect((await c.queries.list(me, {}))[0]).toMatchObject({ name: "Climbing log", entries: 1 });
    await expect(c.queries.entries(me, { collectionId: log.id })).rejects.toThrow(/locked/);
  });

  it("changes fields and keeps old answers, removes entries and collections", async () => {
    const { c, me } = setup();
    const log = await c.commands.create(me, climbing);
    const e = await c.commands.add(me, { collectionId: log.id, values: { route: "A", grade: "5a" } });
    await c.commands.update(me, { id: log.id, name: "Climbs", fields: [climbing.fields[0]!] });
    const [kept] = await c.queries.entries(me, { collectionId: log.id });
    expect(kept!.values).toEqual({ route: "A", grade: "5a" });
    await expect(c.commands.create(me, { name: "Bad", fields: [{ key: "x", label: "X", kind: "choice" }] })).rejects.toThrow(/needs choices/);
    expect(await c.commands.removeEntry(me, { id: e.id })).toEqual({ removed: true });
    await c.commands.add(me, { collectionId: log.id, values: { route: "B" } });
    expect(await c.commands.remove(me, { id: log.id })).toEqual({ removed: 2 });
    expect(await c.queries.list(me, {})).toEqual([]);
  });

  it("is found by search, named for the assistant without its entries, and counted on dashboards", async () => {
    const { c, me, as, tick } = setup();
    const log = await c.commands.create(me, climbing);
    await c.commands.create(me, { name: "Books to read", fields: [{ key: "title", label: "Title", kind: "text" }] });
    expect((await c.queries.lookup(me, { query: "clímb" })).map((r) => [r.ref, r.label, r.typeLabel])).toEqual([
      [`collection:${log.id}`, "Climbing log", "Collection"],
    ]);
    expect(await c.queries.lookup(as(2, 1), { query: "climb" })).toEqual([]);

    await c.commands.add(me, { collectionId: log.id, values: { route: "Secret route name" } });
    tick(1);
    await c.commands.add(me, { collectionId: log.id, values: { route: "Another" } });
    const [ctx] = await c.queries.context(me, { refs: [`collection:${log.id}`], language: "en" });
    expect(ctx).toMatchObject({ title: "Collection Climbing log", facts: { entries: 2, lastAdded: "2026-12-11" } });
    expect(ctx!.text).toContain("Grade (one of: 5a, 5b, 6a)");
    expect(JSON.stringify(ctx)).not.toContain("Secret");
    expect(await c.queries.context(as(2, 1), { refs: [`collection:${log.id}`], language: "en" })).toEqual([]);

    // One for all, then one per collection (by name: Books, then Climbing).
    const metrics = await c.queries.metrics(me, { language: "cs" });
    expect(metrics.map((m) => m.label)).toEqual(["Přidané záznamy", "Přidáno do: Books to read", "Přidáno do: Climbing log"]);
    expect(metrics[2]!.key).toBe(`added.${log.id}`);
    const m = await c.queries.measure(me, { metric: `added.${log.id}`, from: "2026-12-10", to: "2026-12-11", by: "day" });
    expect(m).toEqual({
      total: 2,
      series: [
        { key: "2026-12-10", value: 1 },
        { key: "2026-12-11", value: 1 },
      ],
    });
    await expect(c.queries.measure(as(2, 1), { metric: `added.${log.id}`, from: "2026-12-10", to: "2026-12-11" })).rejects.toThrow(/no metric/);
  });

  it("exports the owner's entries decrypted only to them, and erases everything", async () => {
    const { c, me, lock, unlock } = setup();
    const log = await c.commands.create(me, climbing);
    await c.commands.add(me, { collectionId: log.id, values: { route: "Mine" } });
    lock(1);
    const locked = JSON.stringify(await privacy.run("export", me as never, "user", 1));
    expect(locked).toContain("Climbing log");
    expect(locked).not.toContain("Mine");
    unlock(1);
    expect(JSON.stringify(await privacy.run("export", me as never, "user", 1))).toContain("Mine");
    await privacy.run("erase", me as never, "user", 1);
    expect(await c.queries.list(me, {})).toEqual([]);
  });
});

describe("collections with a session (something acting for the owner)", () => {
  it("is limited to the collections the session was granted", async () => {
    const { c, me } = setup();
    const log = await c.commands.create(me, climbing);
    const books = await c.commands.create(me, { name: "Books", fields: [{ key: "title", label: "Title", kind: "text" as const }] });
    await c.commands.add(me, { collectionId: books.id, values: { title: "Dune" } });
    const proto = {
      ...me,
      session: {
        id: "prototype:1",
        label: "Climbing coach",
        statements: [
          { effect: "allow" as const, actions: ["collections:get", "collections:entries", "collections:add"], resources: [`collections:collection/${log.id}`] },
        ],
      },
    };
    const added = await c.commands.add(proto, { collectionId: log.id, values: { route: "Arête" } });
    expect((await c.queries.entries(proto, { collectionId: log.id })).map((e) => e.values.route)).toEqual(["Arête"]);
    await expect(c.queries.entries(proto, { collectionId: books.id })).rejects.toThrow(/not allowed/);
    await expect(c.commands.add(proto, { collectionId: books.id, values: { title: "X" } })).rejects.toThrow(/not allowed/);
    await expect(c.commands.edit(proto, { id: added.id, values: { route: "B" } })).rejects.toMatchObject({ status: 403 });
    await expect(c.commands.removeEntry(proto, { id: added.id })).rejects.toMatchObject({ status: 403 });
    await expect(c.queries.list(proto, {})).rejects.toMatchObject({ status: 403 });
  });
});
