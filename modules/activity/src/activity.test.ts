import { defineContract } from "@hakeee/module-host";
import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { activityContract } from "./contract.js";
import { createActivityServer, type Mention } from "./server.js";

// Another module whose events show in the records' feeds, like notes.
const docsContract = defineContract({
  id: "docs",
  version: 1,
  commands: { write: { input: z.object({ target: z.string(), title: z.string() }), output: z.object({}), vault: false } },
  events: { written: z.object({ orgId: z.number(), target: z.string(), title: z.string(), by: z.number() }) },
});
const docs = defineServerModule({
  contract: docsContract,
  implement: (ctx) => ({
    commands: {
      write: async (call, { target, title }) => {
        await ctx.emit(call, "written", { orgId: call.orgId ?? 0, target, title, by: call.userId });
        return {};
      },
    },
  }),
});

// Users 1 manages; user 4 may not see client 5; nobody may see client 9.
const authorize = async (caller: { userId: number }, action: string) => action !== "activity:manageAll" || caller.userId === 1;
const notified: Mention[] = [];
// biome-ignore lint: any contract
let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

function setup() {
  notified.length = 0;
  let clock = Date.UTC(2026, 11, 1, 9, 0);
  const t = createTestHost(
    [
      docs,
      createActivityServer({
        now: () => (clock += 60_000),
        access: { client: (call, ref) => ["4", "5"].includes(ref.id) && !(call.userId === 4 && ref.id === "5") },
        notify: (_call, m) => void notified.push(m),
        sources: [
          {
            contract: docsContract,
            event: "written",
            target: (p: { target: string }) => p.target,
            text: (p: { title: string }, language) => (language === "cs" ? `Dokument: ${p.title}` : `Document: ${p.title}`),
            actor: (p: { by: number }) => p.by,
          },
        ],
      }),
      coordinator,
    ],
    { authorize: authorize as never },
  );
  return { ...t, activity: t.host.client(activityContract), docs: t.host.client(docsContract) };
}

describe("comments", () => {
  it("comments and replies on records the caller may see, one level deep", async () => {
    const { activity, as } = setup();
    await expect(activity.commands.comment(as(4, 1), { target: "client:5", text: "Hi" })).rejects.toThrow(/no such record/);
    await expect(activity.commands.comment(as(3, 1), { target: "invoice:1", text: "Hi" })).rejects.toThrow(/no such record/);
    const a = await activity.commands.comment(as(3, 1), { target: "client:4", text: "First lesson went well." });
    const b = await activity.commands.comment(as(2, 1), { target: "client:4", text: "Second thought" });
    const reply = await activity.commands.comment(as(2, 1), { target: "client:4", text: "Great!", parentId: a.id });
    await expect(activity.commands.comment(as(3, 1), { target: "client:4", text: "x", parentId: reply.id })).rejects.toThrow(/replies have no replies/);
    await expect(activity.commands.comment(as(3, 1), { target: "client:5", text: "x", parentId: a.id })).rejects.toThrow(/another record/);
    expect((await activity.queries.comments(as(3, 1), { target: "client:4" })).map((c) => [c.text, c.parentId])).toEqual([
      ["First lesson went well.", null],
      ["Great!", a.id],
      ["Second thought", null],
    ]);
    expect(await activity.queries.comments(as(3, 2), { target: "client:4" })).toEqual([]);

    // The author edits; others can't; a manager removes, replies go with the comment.
    await expect(activity.commands.edit(as(2, 1), { id: a.id, text: "Mine" })).rejects.toThrow(/only the author/);
    expect((await activity.commands.edit(as(3, 1), { id: a.id, text: "First lesson went very well." })).editedAt).not.toBeNull();
    await expect(activity.commands.remove(as(3, 1), { id: b.id })).rejects.toThrow(/only the author/);
    expect(await activity.commands.remove(as(1, 1), { id: a.id })).toEqual({ removed: 2 });
    expect((await activity.queries.comments(as(3, 1), { target: "client:4" })).map((c) => c.id)).toEqual([b.id]);
  });

  it("notifies the people mentioned who may see the record, never the author, and newly mentioned ones on edit", async () => {
    const { activity, as } = setup();
    const c = await activity.commands.comment(as(3, 1), { target: "client:5", text: "@Jan @Petr @Tereza look", mentions: [2, 4, 3] });
    // Petr (4) can't see client 5; Tereza wrote it.
    expect(c.mentions).toEqual([2]);
    expect(notified).toEqual([{ userIds: [2], commentId: c.id, target: "client:5", authorId: 3, text: "@Jan @Petr @Tereza look" }]);
    await activity.commands.edit(as(3, 1), { id: c.id, text: "@Jan @Hana look", mentions: [2, 1] });
    expect(notified.at(-1)!.userIds).toEqual([1]);
    expect((await activity.queries.mentions(as(1, 1), {})).map((m) => m.id)).toEqual([c.id]);
    expect(await activity.queries.mentions(as(4, 1), {})).toEqual([]);
  });

  it("keeps a feed of comments and the events the app maps to the record, newest first", async () => {
    const { activity, docs, as } = setup();
    await activity.commands.comment(as(3, 1), { target: "client:4", text: "Booked the hall." });
    await docs.commands.write(as(2, 1), { target: "client:4", title: "Training plan" });
    await docs.commands.write(as(2, 1), { target: "client:5", title: "Other" });
    const feed = await activity.queries.feed(as(3, 1), { target: "client:4", language: "cs" });
    expect(feed.map((i) => (i.kind === "event" ? [i.kind, i.text, i.actorId] : [i.kind, i.comment.text]))).toEqual([
      ["event", "Dokument: Training plan", 2],
      ["comment", "Booked the hall."],
    ]);
    await expect(activity.queries.feed(as(4, 1), { target: "client:5" })).rejects.toThrow(/no such record/);
  });
});

describe("activity as a source", () => {
  it("offers rules triggers and an action, tells the assistant, exports and erases", async () => {
    const { activity, as } = setup();
    const catalog = await activity.queries.automation(as(1, 1), { language: "en" });
    expect(catalog.triggers.map((t) => t.key)).toEqual(["commented", "mentioned"]);
    const { result } = await activity.commands.automate(as(1, 1), {
      action: "comment",
      params: { target: "client:4", text: "Reminder sent.", mention: [2] },
      payload: {},
      language: "en",
      ruleId: 1,
    });
    expect(result).toMatchObject({ commentId: expect.any(Number) });
    expect(notified.at(-1)!.userIds).toEqual([2]);

    const [item] = await activity.queries.context(as(3, 1), { refs: ["client:4"], language: "en" });
    expect(item).toMatchObject({ ref: "client:4", title: "Comments", text: "2026-12-01: Reminder sent." });

    expect((await privacy!.run("export", as(1), "user", 1))[0]!.result).toMatchObject({ comments: [{ text: "Reminder sent." }] });
    expect(await privacy!.run("erase", as(1), "user", 1)).toEqual([{ module: "activity", result: { anonymized: 1 } }]);
    expect(await privacy!.run("erase", as(1), "client", 4)).toEqual([{ module: "activity", result: { removed: 1 } }]);
  });
});
