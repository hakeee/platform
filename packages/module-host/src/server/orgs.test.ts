import { createLegacyScope, createVaultScope, deriveScopeKeys, generateDek } from "@hakeee/vault-service";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { integer, sqliteTable } from "drizzle-orm/sqlite-core";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineContract } from "../contract.js";
import { OperationError } from "../index.js";
import { ModuleCompositionError } from "../resolve.js";
import { createServerHost, defineServerModule, type Caller, type OperationEvent } from "./index.js";

const where = defineContract({
  id: "where",
  version: 1,
  queries: { org: { input: z.object({}), output: z.number().nullable(), vault: false } },
  commands: { touch: { input: z.object({}), output: z.object({}), vault: false } },
  events: { touched: z.object({}) },
});

function setup(seen: (Caller | undefined)[], events: OperationEvent[] = []) {
  const module = defineServerModule({
    contract: where,
    implement: (ctx) => {
      ctx.on(where, "touched", (call) => void seen.push(call));
      return {
        queries: { org: (call) => call.orgId ?? null },
        commands: {
          touch: async (call) => {
            await ctx.emit(call, "touched", {});
            return {};
          },
        },
      };
    },
  });
  const authorized: Caller[] = [];
  const host = createServerHost({
    modules: [module],
    db: drizzle(new Database(":memory:")),
    vaultFor: () => undefined,
    requireVault: (_request, reply) => void reply.code(423).send({ error: "vault locked" }),
    requireCaller: (request) => ({ userId: Number(request.headers["x-user"] ?? 1), sessionId: "s" }),
    orgs: {
      // What an app does: the org the web app asked for, if the caller is a member.
      resolve: (request, caller) => {
        const asked = request.headers["x-org"];
        if (asked === undefined) return undefined;
        if (caller.userId !== 1 && asked === "2") throw new OperationError(403, "not a member of that organization");
        return Number(asked);
      },
    },
    authorize: (caller) => {
      authorized.push(caller);
      return true;
    },
    onOperation: (e) => void events.push(e),
    logError: () => {},
    live: false,
  });
  return { host, authorized };
}

describe("organizations", () => {
  it("resolves the org from the request and carries it through the call, IAM, events and the audit hook", async () => {
    const seen: (Caller | undefined)[] = [];
    const events: OperationEvent[] = [];
    const { host, authorized } = setup(seen, events);
    const app = Fastify();
    await app.register(host.routes, { prefix: "/m" });
    const rpc = (op: string, headers: Record<string, string>) => app.inject({ method: "POST", url: `/m/where/rpc/${op}`, headers, payload: {} });

    expect((await rpc("org", { "x-org": "2" })).json()).toBe(2);
    expect((await rpc("org", {})).json()).toBeNull();
    // Never from the input: a body can't pick the org.
    expect((await app.inject({ method: "POST", url: "/m/where/rpc/org", headers: {}, payload: { orgId: 2 } })).json()).toBeNull();

    const refused = await rpc("org", { "x-user": "5", "x-org": "2" });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: "not a member of that organization" });

    await rpc("touch", { "x-org": "3" });
    expect(seen).toEqual([{ userId: 1, sessionId: "s", orgId: 3 }]);
    expect(authorized.at(-1)).toEqual({ userId: 1, sessionId: "s", orgId: 3 });
    expect(events.at(-1)?.caller).toEqual({ userId: 1, sessionId: "s", orgId: 3 });
  });

  it("passes the org through in-process calls, and leaves it out when there is none", async () => {
    const { host } = setup([]);
    expect(await host.client(where).queries.org({ userId: 1, sessionId: "s", orgId: 4 }, {})).toBe(4);
    expect(await host.client(where).queries.org({ userId: 1, sessionId: "s" }, {})).toBeNull();
  });

  it("stores the org with a job and runs the job in it", async () => {
    const dek = generateDek();
    const ran: Caller[] = [];
    let enqueue!: (caller: Caller) => Promise<number>;
    const host = createServerHost({
      modules: [
        defineServerModule({
          id: "reports",
          jobs: { build: z.object({}) },
          setup(ctx) {
            ctx.jobs.handle("build", (call) => void ran.push({ userId: call.userId, sessionId: call.sessionId, orgId: call.orgId }));
            enqueue = (caller) => ctx.jobs.enqueue(caller, "build", {});
          },
        }),
      ],
      db: drizzle(new Database(":memory:")),
      vaultFor: () => ({ userId: 1, scope: (n: string) => createVaultScope(n, deriveScopeKeys(dek, n)), legacy: createLegacyScope(dek) }),
      requireVault: () => undefined,
      orgs: { resolve: () => undefined },
      live: false,
    });
    host.migrate();
    await enqueue({ userId: 1, sessionId: "s", orgId: 7 });
    await enqueue({ userId: 1, sessionId: "s" });
    await host.jobs.runDue();
    expect(ran).toEqual([
      { userId: 1, sessionId: "s", orgId: 7 },
      { userId: 1, sessionId: "s", orgId: undefined },
    ]);
  });

  it("refuses to boot with a table that has no org_id, unless it's declared global", () => {
    const notes = sqliteTable("notes_note", { id: integer("id").primaryKey() });
    const scoped = sqliteTable("notes_tag", { id: integer("id").primaryKey(), orgId: integer("org_id").notNull() });
    const host = (globalTables?: string[], hostGlobal?: string[]) =>
      createServerHost({
        modules: [defineServerModule({ id: "notes", schema: { notes, scoped }, globalTables })],
        db: drizzle(new Database(":memory:")),
        vaultFor: () => undefined,
        requireVault: () => undefined,
        orgs: { resolve: () => undefined, globalTables: hostGlobal },
        live: false,
      });
    expect(() => host()).toThrow(ModuleCompositionError);
    expect(() => host()).toThrow(/"notes_note" has no org_id/);
    expect(() => host(["notes_note"])).not.toThrow();
    expect(() => host(undefined, ["notes_note"])).not.toThrow();
  });
});
