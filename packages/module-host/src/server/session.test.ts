import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { Caller, CallerSession } from "../client.js";
import { defineContract } from "../contract.js";
import { OperationError } from "../index.js";
import { createServerHost, defineServerModule, type OperationEvent } from "./index.js";

const notesContract = defineContract({
  id: "notes",
  version: 1,
  resources: { note: { description: "A note." } },
  queries: {
    read: { input: z.object({ id: z.number() }), output: z.string(), vault: false, resource: "note" },
    count: { input: z.object({}), output: z.number(), vault: false },
  },
  commands: {
    write: { input: z.object({ id: z.number() }), output: z.object({}), vault: false, resource: "note" },
    share: { input: z.object({ id: z.number() }), output: z.object({}), vault: false },
    later: { input: z.object({}), output: z.object({}), vault: false },
  },
});
const shareContract = defineContract({
  id: "share",
  version: 1,
  commands: { send: { input: z.object({}), output: z.object({}), vault: false } },
});
const share = defineServerModule({ contract: shareContract, implement: { commands: { send: () => ({}) } } });

const notes = defineServerModule({
  contract: notesContract,
  requires: [share],
  jobs: { tidy: z.object({}) },
  implement: (ctx) => ({
    queries: {
      read: async (call, { id }) => {
        if (!(await ctx.can(call, "notes:read", notesContract.resources.note.of(id)))) throw new OperationError(403, "not that note");
        return `note ${id}`;
      },
      count: () => 3,
    },
    commands: {
      write: async (call, { id }) => {
        if (!(await ctx.can(call, "notes:write", notesContract.resources.note.of(id)))) throw new OperationError(403, "not that note");
        return {};
      },
      // Calls another module in turn: the session is checked there too.
      share: async (call) => {
        await ctx.use(shareContract).commands.send(call, {});
        return {};
      },
      later: async (call) => {
        await ctx.jobs.enqueue(call, "tidy", {});
        return {};
      },
    },
  }),
  setup: (ctx) => ctx.jobs.handle("tidy", () => {}),
});

function setup(authorize?: (caller: Caller, action: string) => boolean) {
  const events: OperationEvent[] = [];
  const host = createServerHost({
    modules: [notes],
    db: drizzle(new Database(":memory:")),
    vaultFor: () => undefined,
    requireVault: (_request, reply) => void reply.code(423).send({ error: "vault locked" }),
    requireCaller: (_request, reply) => void reply.code(401).send({ error: "login required" }),
    ...(authorize ? { authorize } : {}),
    onOperation: (e) => void events.push(e),
    logError: () => {},
    live: false,
  });
  return { client: host.client(notesContract), events };
}

const person: Caller = { userId: 7, sessionId: "s" };
const via = (statements: CallerSession["statements"]): Caller => ({ ...person, session: { id: "prototype:3", label: "Reading list", statements } });

describe("caller sessions", () => {
  it("allow only what the session's statements allow, on top of the person's own rights", async () => {
    const { client } = setup((_c, action) => action !== "notes:count");
    const proto = via([{ effect: "allow", actions: ["notes:read", "notes:count", "notes:write"] }]);
    expect(await client.queries.read(proto, { id: 1 })).toBe("note 1");
    // The person may not count, so neither may anything acting for them.
    await expect(client.queries.count(proto, {})).rejects.toMatchObject({ status: 403 });
    // Not in the session: refused although the person may.
    await expect(client.commands.share(proto, { id: 1 })).rejects.toMatchObject({ status: 403 });
    expect(await client.commands.share(person, { id: 1 })).toEqual({});
  });

  it("scope to records, and are checked again on every call made for them", async () => {
    const { client } = setup();
    const proto = via([
      { effect: "allow", actions: ["notes:read"], resources: ["notes:note/4"] },
      { effect: "allow", actions: ["notes:share"] },
    ]);
    expect(await client.queries.read(proto, { id: 4 })).toBe("note 4");
    await expect(client.queries.read(proto, { id: 5 })).rejects.toThrow(/not that note/);
    // A scoped allow never opens an operation that doesn't check records.
    await expect(client.commands.write(proto, { id: 4 })).rejects.toMatchObject({ status: 403 });
    // share is allowed, but the share module's send it calls isn't.
    await expect(client.commands.share(proto, { id: 4 })).rejects.toMatchObject({ status: 403 });
    // A deny beats the allow.
    const denied = via([
      { effect: "allow", actions: ["notes:*"] },
      { effect: "deny", actions: ["notes:write"] },
    ]);
    await expect(client.commands.write(denied, { id: 1 })).rejects.toMatchObject({ status: 403 });
  });

  it("can't queue a job, which would run later as the person alone", async () => {
    const { client } = setup();
    await expect(client.commands.later(via([{ effect: "allow", actions: ["notes:later"] }]), {})).rejects.toThrow(/job can't be queued for Reading list/);
  });

  it("are audited with who acted for the person, even in-process", async () => {
    const { client, events } = setup();
    const proto = via([{ effect: "allow", actions: ["notes:read"], resources: ["notes:note/4"] }]);
    await client.queries.read(proto, { id: 4 });
    await client.queries.read(proto, { id: 5 }).catch(() => {});
    await client.queries.read(person, { id: 4 });
    expect(events.map((e) => [e.action, e.outcome, e.via?.label])).toEqual([
      ["notes:read", "ok", "Reading list"],
      ["notes:read", "denied", "Reading list"],
    ]);
    expect(events[0]).toMatchObject({ caller: { userId: 7 }, kind: "query", ip: "", via: { id: "prototype:3" } });
  });
});
