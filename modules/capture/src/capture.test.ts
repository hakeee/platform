import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { seal } from "@hakeee/vault-service/seal";
import { describe, expect, it } from "vitest";
import { captureContract, SEAL_CONTEXT } from "./contract.js";
import { createCaptureServer } from "./server.js";

let privacy: ServerContext<any, any, any>["privacy"];
// What an app's module does with entries: Ebba's journal would take the feelings.
const heard: { kind: string; text: string; orgId?: number }[] = [];
const journal = defineServerModule({
  id: "journal",
  requires: [captureContract],
  setup: (ctx) => {
    privacy = ctx.privacy;
    ctx.on(captureContract, "captured", async (call, e) => {
      const [entry] = await ctx.use(captureContract).queries.get(call, { ids: [e.entryId] });
      heard.push({ kind: e.kind, text: entry!.text, orgId: call.orgId });
    });
  },
});

function setup(options: Parameters<typeof createCaptureServer>[0] = {}) {
  heard.length = 0;
  const t = createTestHost([
    createCaptureServer({ kinds: { idea: { en: "Idea", cs: "Nápad" }, feeling: { en: "Feeling", cs: "Pocit" } }, ...options }),
    journal,
  ]);
  const capture = t.host.client(captureContract);
  const me = t.as(1, 1);
  /** Seals as a device would, with the key the server published. */
  const sealed = async (text: string, kind?: string, key?: string, capturedAt = "2026-12-12T21:30:00.000Z") => {
    const publicKey = key ?? (await capture.queries.sealKey(me, {})).publicKey!;
    return Buffer.from(await seal(Buffer.from(publicKey, "base64"), SEAL_CONTEXT, JSON.stringify({ text, kind, capturedAt }))).toString("base64");
  };
  return { ...t, capture, me, sealed };
}

describe("capture", () => {
  it("accepts sealed entries while locked and opens them on unlock", async () => {
    const { capture, me, sealed, unlock, lock } = setup();
    expect(await capture.queries.sealKey(me, {})).toEqual({ publicKey: null });
    unlock(1);
    const { publicKey } = await capture.commands.settle(me, {});
    expect((await capture.queries.sealKey(me, {})).publicKey).toBe(publicKey);
    lock(1);

    const a = await sealed("An app that learns my routines", "idea");
    const b = await sealed("Tired but calm after the walk", "feeling", undefined, "2026-12-12T21:40:00.000Z");
    expect(
      await capture.commands.drop(me, {
        entries: [
          { id: "device-a-1", sealed: a },
          { id: "device-a-2", sealed: b },
        ],
      }),
    ).toEqual({ accepted: 2, waiting: 2 });
    // Sent twice (a flaky connection): kept once.
    expect(await capture.commands.drop(me, { entries: [{ id: "device-a-1", sealed: a }] })).toEqual({ accepted: 0, waiting: 2 });
    await expect(capture.queries.list(me, {})).rejects.toThrow(/locked/);

    unlock(1);
    expect(await capture.commands.settle(me, {})).toMatchObject({ opened: 2, failed: 0 });
    const list = await capture.queries.list(me, {});
    // Newest first, by when they were written on the device.
    expect(list.map((e) => [e.kind, e.text, e.status, e.capturedAt])).toEqual([
      ["feeling", "Tired but calm after the walk", "open", "2026-12-12T21:40:00.000Z"],
      ["idea", "An app that learns my routines", "open", "2026-12-12T21:30:00.000Z"],
    ]);
    expect(heard.map((h) => [h.kind, h.text, h.orgId])).toEqual([
      ["idea", "An app that learns my routines", 1],
      ["feeling", "Tired but calm after the walk", 1],
    ]);
    expect(await capture.queries.pending(me, {})).toEqual({ waiting: 0 });
    // Opened already: a late resend of the same entry is skipped too.
    expect(await capture.commands.drop(me, { entries: [{ id: "device-a-1", sealed: a }] })).toEqual({ accepted: 0, waiting: 0 });
    // Also once it's gone from the inbox (deleted, or taken by a journal): it doesn't come back.
    const feeling = list.find((e) => e.kind === "feeling")!;
    await capture.commands.remove(me, { id: feeling.id });
    expect(await capture.commands.drop(me, { entries: [{ id: "device-a-2", sealed: b }] })).toEqual({ accepted: 0, waiting: 0 });
  });

  it("seals on arrival what a page without WebCrypto sends, once the key exists", async () => {
    const { capture, me, unlock, lock, sqlite } = setup();
    const entry = { text: "written over plain http", kind: "idea", capturedAt: "2026-12-12T20:00:00.000Z" };
    await expect(capture.commands.write(me, { id: "plain-page-1", entry })).rejects.toThrow(/unlock once/);
    unlock(1);
    await capture.commands.settle(me, {});
    lock(1);
    expect(await capture.commands.write(me, { id: "plain-page-1", entry })).toEqual({ accepted: 1, waiting: 1 });
    expect(await capture.commands.write(me, { id: "plain-page-1", entry })).toEqual({ accepted: 0, waiting: 1 });
    expect(JSON.stringify(sqlite.prepare("SELECT * FROM capture_sealed").all())).not.toContain("plain http");
    unlock(1);
    await capture.commands.settle(me, {});
    expect((await capture.queries.list(me, {})).map((e) => [e.kind, e.text, e.capturedAt])).toEqual([
      ["idea", "written over plain http", "2026-12-12T20:00:00.000Z"],
    ]);
  });

  it("forgets received ids after 30 days", async () => {
    let clock = Date.parse("2026-12-12T22:00:00Z");
    const { capture, me, sealed, unlock, sqlite } = setup({ now: () => clock });
    unlock(1);
    await capture.commands.settle(me, {});
    const box = await sealed("once");
    await capture.commands.drop(me, { entries: [{ id: "old-entry-1", sealed: box }] });
    clock += 31 * 86_400_000;
    await capture.commands.drop(me, { entries: [{ id: "new-entry-1", sealed: await sealed("later") }] });
    expect((sqlite.prepare("SELECT client_id FROM capture_received").all() as { client_id: string }[]).map((r) => r.client_id)).toEqual(["new-entry-1"]);
  });

  it("never keeps anything readable: sealed in transit and at rest, encrypted once opened", async () => {
    const { capture, me, sealed, unlock, sqlite } = setup();
    unlock(1);
    await capture.commands.settle(me, {});
    await capture.commands.drop(me, { entries: [{ id: "abcdefgh", sealed: await sealed("my secret plan") }] });
    expect(JSON.stringify(sqlite.prepare("SELECT * FROM capture_sealed").all())).not.toContain("secret");
    await capture.commands.settle(me, {});
    const rows = sqlite.prepare("SELECT text FROM capture_entry").all() as { text: Buffer }[];
    expect(rows.map((r) => r.text.toString("utf8")).join()).not.toContain("secret");
  });

  it("drops what was sealed for someone else, and refuses what isn't sealed", async () => {
    const { capture, me, as, sealed, unlock } = setup();
    unlock(1);
    unlock(2);
    await capture.commands.settle(me, {});
    const otherKey = (await capture.commands.settle(as(2, 1), {})).publicKey;
    await capture.commands.drop(me, { entries: [{ id: "shared-device-1", sealed: await sealed("for user 2", "idea", otherKey) }] });
    expect(await capture.commands.settle(me, {})).toMatchObject({ opened: 0, failed: 1 });
    expect(await capture.queries.pending(me, {})).toEqual({ waiting: 0 });
    await expect(
      capture.commands.drop(me, {
        entries: [{ id: "plain-text", sealed: Buffer.from("hello there, not sealed at all, not at all, nope").toString("base64") }],
      }),
    ).rejects.toThrow(/not a sealed entry/);
  });

  it("bounds what waits locked", async () => {
    const { capture, me, sealed, unlock } = setup({ maxWaiting: 2 });
    unlock(1);
    await capture.commands.settle(me, {});
    const box = await sealed("x");
    await capture.commands.drop(me, {
      entries: [
        { id: "aaaaaaaa", sealed: box },
        { id: "bbbbbbbb", sealed: box },
      ],
    });
    await expect(capture.commands.drop(me, { entries: [{ id: "cccccccc", sealed: box }] })).rejects.toThrow(/too many/);
  });

  it("keeps kinds to the app's, entries to their org, and lets them be finished, edited and removed", async () => {
    const { capture, me, as, sealed, unlock } = setup();
    unlock(1);
    unlock(2);
    await capture.commands.settle(me, {});
    await capture.commands.drop(me, { entries: [{ id: "org1-entry", sealed: await sealed("no kind given") }] });
    await capture.commands.drop(as(1, 2), { entries: [{ id: "org2-entry", sealed: await sealed("in the other org", "nonsense") }] });
    await capture.commands.settle(me, {});
    const [mine] = await capture.queries.list(me, {});
    expect(mine).toMatchObject({ kind: "idea", text: "no kind given" });
    expect((await capture.queries.list(as(1, 2), {})).map((e) => [e.text, e.kind])).toEqual([["in the other org", "idea"]]);
    expect(heard.map((h) => h.orgId)).toEqual([1, 2]);
    expect(await capture.queries.get(as(1, 2), { ids: [mine!.id] })).toEqual([]);

    await expect(capture.commands.update(me, { id: mine!.id, kind: "task" })).rejects.toThrow(/no kind/);
    const done = await capture.commands.update(me, { id: mine!.id, status: "done", kind: "feeling", text: "edited" });
    expect(done).toMatchObject({ status: "done", kind: "feeling", text: "edited" });
    expect(await capture.queries.list(me, { status: "open" })).toEqual([]);
    expect(await capture.queries.list(me, { kind: "feeling" })).toHaveLength(1);
    await expect(capture.commands.update(as(2, 1), { id: mine!.id, status: "open" })).rejects.toThrow(/no such entry/);
    expect(await capture.commands.remove(as(2, 1), { id: mine!.id })).toEqual({ removed: false });
    expect(await capture.commands.remove(me, { id: mine!.id })).toEqual({ removed: true });
    expect(await capture.queries.kinds(me, { language: "cs" })).toEqual([
      { key: "idea", label: "Nápad" },
      { key: "feeling", label: "Pocit" },
    ]);
  });

  it("exports a person's own entries decrypted, and erases them with their key", async () => {
    const { capture, me, sealed, unlock, lock } = setup();
    unlock(1);
    await capture.commands.settle(me, {});
    await capture.commands.drop(me, { entries: [{ id: "export-1", sealed: await sealed("keep this") }] });
    await capture.commands.settle(me, {});
    await capture.commands.drop(me, { entries: [{ id: "export-2", sealed: await sealed("still sealed") }] });
    lock(1);
    const locked = JSON.stringify(await privacy.run("export", me as never, "user", 1));
    expect(locked).not.toContain("keep this");
    expect(locked).toContain('"waitingToBeOpened":1');
    unlock(1);
    expect(JSON.stringify(await privacy.run("export", me as never, "user", 1))).toContain("keep this");
    await privacy.run("erase", me as never, "user", 1);
    expect(await capture.queries.list(me, {})).toEqual([]);
    expect(await capture.queries.sealKey(me, {})).toEqual({ publicKey: null });
  });
});
