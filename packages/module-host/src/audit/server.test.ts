import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import Fastify from "fastify";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineContract } from "../contract.js";
import { createServerHost, defineServerModule, migrationsTableFor, type ServerContext } from "../server/index.js";
import { auditContract } from "./contract.js";
import { createAudit, describeInput } from "./server.js";

const things = defineContract({
  id: "things",
  version: 1,
  queries: {
    list: { input: z.object({}), output: z.array(z.number()), vault: false },
    export: { input: z.object({ format: z.string() }), output: z.string(), vault: false },
  },
  commands: { save: { input: z.object({ id: z.number(), note: z.string(), userId: z.number().optional() }), output: z.object({}), vault: false } },
});

function setup(clock = { t: Date.UTC(2026, 11, 1) }) {
  let privacy: ServerContext<any, any, any>["privacy"] | undefined;
  const audit = createAudit({ sensitiveQueries: ["things:export"], namedFields: { "things:export": ["format"] }, now: () => clock.t, logError: () => {} });
  const sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE user (id INTEGER PRIMARY KEY)");
  for (const id of [1, 2, 3]) sqlite.prepare("INSERT INTO user VALUES (?)").run(id);
  const host = createServerHost({
    modules: [
      audit.module,
      defineServerModule({ contract: things, implement: { queries: { list: () => [], export: () => "x" }, commands: { save: () => ({}) } } }),
      defineServerModule({ id: "probe", setup: (ctx) => void (privacy = ctx.privacy) }),
    ],
    db: drizzle(sqlite),
    sharedTables: ["user"],
    vaultFor: () => undefined,
    requireVault: () => undefined,
    requireCaller: (request) => ({ userId: Number(request.headers["x-user"] ?? 1), sessionId: "s" }),
    orgs: { resolve: (request) => (request.headers["x-org"] ? Number(request.headers["x-org"]) : undefined) },
    authorize: (caller, action) => action !== "audit:allOrgs" || caller.userId === 1,
    onOperation: audit.onOperation,
    live: false,
  });
  host.migrate();
  return { audit, host, sqlite, clock, privacy: () => privacy! };
}

describe("audit", () => {
  it("records changes, refusals and sensitive reads with ids and the org, never contents", async () => {
    const { host } = setup();
    const app = Fastify();
    await app.register(host.routes, { prefix: "/m" });
    const rpc = (op: string, payload: object, org = "4") => app.inject({ method: "POST", url: `/m/things/rpc/${op}`, headers: { "x-org": org }, payload });
    await rpc("list", {});
    await rpc("save", { id: 5, note: "private words", userId: 2 });
    await rpc("export", { format: "xlsx" });
    await rpc("save", { id: "nope" });

    const events = await host.client(auditContract).queries.events({ userId: 1, sessionId: "s", orgId: 4 }, {});
    expect(events.map((e) => [e.action, e.outcome, e.orgId, e.targetUserId, e.detail])).toEqual([
      ["things:save", "invalid", 4, null, null],
      ["things:export", "ok", 4, null, 'format="xlsx"'],
      ["things:save", "ok", 4, 2, "id=5 userId=2"],
    ]);
    expect(JSON.stringify(events)).not.toContain("private words");
  });

  it("shows a call acting in an org only that org's events; every org's needs audit:allOrgs", async () => {
    const { audit, host } = setup();
    audit.record({ action: "things:save", outcome: "ok", orgId: 1, actorId: 2 });
    audit.record({ action: "things:save", outcome: "ok", orgId: 2, actorId: 2 });
    audit.onAuth({ action: "login.password", outcome: "failed", email: "who@example.com", ip: "10.0.0.1" });
    const events = host.client(auditContract).queries.events;
    expect((await events({ userId: 2, sessionId: "s", orgId: 1 }, {})).map((e) => e.orgId)).toEqual([1]);
    await expect(events({ userId: 2, sessionId: "s", orgId: 1 }, { allOrgs: true })).rejects.toThrow(/audit:allOrgs/);
    expect((await events({ userId: 1, sessionId: "s", orgId: 1 }, { allOrgs: true })).map((e) => e.action)).toEqual([
      "login.password",
      "things:save",
      "things:save",
    ]);
    // Apps without orgs see everything, as before.
    expect(await events({ userId: 2, sessionId: "s" }, { problems: true })).toMatchObject([
      { action: "login.password", email: "who@example.com", orgId: null },
    ]);
  });

  it("prunes after the retention, and exports and anonymizes what it holds about a person", async () => {
    const { audit, sqlite, clock, privacy: privacyOf } = setup();
    audit.onAuth({ action: "login", outcome: "ok", userId: 3, email: "c@example.com", ip: "10.0.0.3" });
    clock.t += 91 * 86_400_000;
    audit.record({ action: "things:save", outcome: "ok", actorId: 1, targetUserId: 3, ip: "10.0.0.1" });
    expect(audit.prune()).toBe(1);
    const privacy = privacyOf();
    expect(await privacy.run("export", { userId: 1, sessionId: "s" }, "user", 3)).toMatchObject([
      { module: "audit", result: { events: [{ action: "things:save" }] } },
    ]);
    await privacy.run("erase", { userId: 1, sessionId: "s" }, "user", 3);
    expect(sqlite.prepare("SELECT ip, email FROM audit_event").all()).toEqual([{ ip: null, email: null }]);
  });

  it("keeps ids and the named fields of an input only", () => {
    expect(describeInput("iam:setUserRoles", { userId: 3, roles: ["admin"], password: "x" })).toBe('userId=3 roles=["admin"]');
    expect(describeInput("notes:add", { clientId: 4, text: "secret" })).toBe("clientId=4");
    expect(describeInput("x:y", [1, 2])).toBeNull();
  });

  it("takes over a database migrated by an app's own audit module (the same first migration), keeping its events", () => {
    // HodyPesTracker's audit module shipped migration 0000 as the built-in one starts: simulate that database.
    const folder = mkdtempSync(join(tmpdir(), "audit-v1-"));
    cpSync(fileURLToPath(new URL("../../migrations/audit", import.meta.url)), folder, { recursive: true });
    const journal = JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8"));
    writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }));
    const sqlite = new Database(":memory:");
    sqlite.exec("CREATE TABLE user (id INTEGER PRIMARY KEY)");
    migrate(drizzle(sqlite), { migrationsFolder: folder, migrationsTable: migrationsTableFor("audit") });
    sqlite.prepare("INSERT INTO audit_event (at, action, outcome) VALUES (1, 'login', 'ok')").run();
    rmSync(folder, { recursive: true });

    const audit = createAudit();
    const host = createServerHost({
      modules: [audit.module],
      db: drizzle(sqlite),
      sharedTables: ["user"],
      vaultFor: () => undefined,
      requireVault: () => undefined,
      requireCaller: () => undefined,
      live: false,
    });
    host.migrate();
    expect(sqlite.prepare("SELECT action, org_id FROM audit_event").all()).toEqual([{ action: "login", org_id: null }]);
  });
});
