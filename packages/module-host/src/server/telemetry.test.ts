import { createLegacyScope, createVaultScope, deriveScopeKeys, generateDek, type VaultHandle } from "@hakeee/vault-service";
import { context, metrics, propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { AggregationTemporality, MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineContract, OperationError } from "../contract.js";
import { JOBS_TABLE, createServerHost, defineServerModule } from "./index.js";
import { querySummary } from "./telemetry.js";

// --- an SDK in memory, like an app's @hakeee/otel/register --------------------

class TestReader extends MetricReader {
  constructor() {
    super({ aggregationTemporalitySelector: () => AggregationTemporality.CUMULATIVE });
  }
  protected onForceFlush() {
    return Promise.resolve();
  }
  protected onShutdown() {
    return Promise.resolve();
  }
}

const exporter = new InMemorySpanExporter();
// SDK 3 takes options, and exports from a promise: tests flush before they look.
const processor = new SimpleSpanProcessor({ exporter });
const reader = new TestReader();
const contextManager = new AsyncLocalStorageContextManager();

beforeAll(() => {
  context.setGlobalContextManager(contextManager.enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [processor] }));
  metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
});
afterAll(() => {
  trace.disable();
  metrics.disable();
  propagation.disable();
  context.disable();
});
beforeEach(() => exporter.reset());

let finished: ReadableSpan[] = [];
const flush = async () => {
  await processor.forceFlush();
  finished = exporter.getFinishedSpans();
};
const spans = () => finished;
const named = (name: string) => spans().find((s) => s.name === name)!;
const parentOf = (span: ReadableSpan) => span.parentSpanContext?.spanId;

// --- a module with a query, failures, an event, a subscriber and a job ---------

const thingsContract = defineContract({
  id: "things",
  version: 1,
  queries: { get: { input: z.object({ id: z.number(), note: z.string() }), output: z.number(), vault: false } },
  commands: {
    remove: { input: z.object({ id: z.number() }), output: z.object({}), vault: false },
    make: { input: z.object({ id: z.number() }), output: z.object({}) },
  },
  events: { made: z.object({ id: z.number() }) },
});

const worked: number[] = [];
const things = defineServerModule({
  contract: thingsContract,
  jobs: { work: z.object({ id: z.number() }) },
  implement: (ctx) => ({
    queries: {
      get: (_call, { id }) => {
        // A real statement, through the same connection drizzle uses.
        const row = (ctx.db as unknown as { $client: Database.Database }).$client.prepare("SELECT ? AS id /* hunter2 */").get(id) as { id: number };
        return row.id;
      },
    },
    commands: {
      remove: (_call, { id }) => {
        if (id === 404) throw new OperationError(404, "no such thing");
        if (id === 500) throw new Error("boom: the secret recipe");
        return {};
      },
      make: async (call, { id }) => {
        await ctx.emit(call, "made", { id });
        await ctx.jobs.enqueue(call, "work", { id });
        return {};
      },
    },
  }),
  setup(ctx) {
    ctx.jobs.handle("work", (_call, { id }) => void worked.push(id));
  },
});

const heard: number[] = [];
const watcher = defineServerModule({
  id: "watcher",
  requires: [thingsContract],
  setup(ctx) {
    ctx.on(thingsContract, "made", (_call, { id }) => {
      if (id === 13) throw new TypeError("unlucky");
      heard.push(id);
    });
  },
});

const sessions = new Map<string, { userId: number; dek: Buffer }>();
const vaultFor = (sessionId: string): VaultHandle | undefined => {
  const s = sessions.get(sessionId);
  return s && { userId: s.userId, scope: (n: string) => createVaultScope(n, deriveScopeKeys(s.dek, n)), legacy: createLegacyScope(s.dek) };
};

async function setup(telemetry?: { userIds?: boolean }) {
  sessions.set("s1", { userId: 7, dek: generateDek() });
  const sqlite = new Database(":memory:");
  const host = createServerHost({
    modules: [things, watcher],
    db: drizzle(sqlite),
    vaultFor,
    requireVault(request, reply) {
      const sessionId = request.headers["x-session"] as string | undefined;
      const vault = sessionId ? vaultFor(sessionId) : undefined;
      if (!sessionId || !vault) return void reply.code(423).send({ error: "vault locked" });
      return { sessionId, userId: vault.userId, vault };
    },
    requireCaller: (request, reply) =>
      request.headers["x-session"] ? { userId: 7, sessionId: request.headers["x-session"] as string } : void reply.code(401).send({ error: "login required" }),
    logError: () => {},
    live: false,
    ...(telemetry ? { telemetry } : {}),
  });
  host.migrate();
  const app = Fastify();
  await app.register(host.routes, { prefix: "/m" });
  const call = (op: string, payload: object) => app.inject({ method: "POST", url: `/m/things/rpc/${op}`, headers: { "x-session": "s1" }, payload });
  return { host, call, sqlite };
}

describe("telemetry", () => {
  it("gives each operation a span named after it, with names and outcome but never its input", async () => {
    const { call } = await setup();
    expect((await call("get", { id: 1, note: "hunter2" })).statusCode).toBe(200);
    await flush();
    const span = named("things.get");
    expect(span.kind).toBe(SpanKind.INTERNAL);
    expect(span.attributes).toMatchObject({
      "hakeee.module": "things",
      "hakeee.contract": "things",
      "hakeee.operation": "get",
      "hakeee.operation.kind": "query",
      "hakeee.outcome": "ok",
    });
    expect(span.attributes["user.id"]).toBeUndefined();
    expect(JSON.stringify(spans().map((s) => s.attributes))).not.toContain("hunter2");
    expect(span.status.code).toBe(SpanStatusCode.UNSET);
  });

  it("keeps refusals out of errors and records real failures by class, without their message", async () => {
    const { call } = await setup();
    await call("remove", { id: 404 });
    await call("remove", { id: "not a number" });
    await call("remove", { id: 500 });
    await flush();
    const [notFound, invalid, failed] = spans().filter((s) => s.name === "things.remove");
    expect(notFound!.attributes).toMatchObject({ "hakeee.outcome": "not-found", "hakeee.status": 404 });
    expect(notFound!.status.code).toBe(SpanStatusCode.UNSET);
    expect(invalid!.attributes).toMatchObject({ "hakeee.outcome": "invalid", "hakeee.status": 400 });
    expect(failed!.status).toEqual({ code: SpanStatusCode.ERROR, message: "Error" });
    expect(failed!.attributes).toMatchObject({ "hakeee.outcome": "error", "error.type": "Error", "exception.type": "Error" });
    expect(String(failed!.attributes["exception.stacktrace"])).toMatch(/^Error\n\s+at /);
    expect(JSON.stringify(failed!.attributes)).not.toContain("secret recipe");
  });

  it("puts subscribers and the job under the command that caused them", async () => {
    const { call, host, sqlite } = await setup();
    expect((await call("make", { id: 1 })).statusCode).toBe(200);
    await flush();
    const command = named("things.make");
    const subscriber = named("things.made → watcher");
    expect(parentOf(subscriber)).toBe(command.spanContext().spanId);
    expect(subscriber.attributes).toMatchObject({ "hakeee.module": "watcher", "hakeee.event": "made" });

    const stored = sqlite.prepare(`SELECT trace_parent FROM ${JOBS_TABLE}`).get() as { trace_parent: string };
    expect(stored.trace_parent).toContain(command.spanContext().traceId);

    exporter.reset();
    expect(await host.jobs.runDue()).toBe(1);
    await flush();
    expect(worked).toContain(1);
    const job = named("job things.work");
    expect(job.kind).toBe(SpanKind.CONSUMER);
    expect(job.spanContext().traceId).toBe(command.spanContext().traceId);
    expect(parentOf(job)).toBe(command.spanContext().spanId);
    expect(job.links[0]?.context.spanId).toBe(command.spanContext().spanId);
    expect(job.attributes).toMatchObject({ "hakeee.job": "work", "hakeee.job.attempt": 1, "hakeee.outcome": "done" });
  });

  it("marks a failing subscriber's span, and the command still succeeds", async () => {
    const { call } = await setup();
    expect((await call("make", { id: 13 })).statusCode).toBe(200);
    await flush();
    const subscriber = named("things.made → watcher");
    expect(subscriber.status.code).toBe(SpanStatusCode.ERROR);
    expect(subscriber.attributes["error.type"]).toBe("TypeError");
    expect(named("things.make").attributes["hakeee.outcome"]).toBe("ok");
  });

  it("adds the user id only when the app asks", async () => {
    const { call } = await setup({ userIds: true });
    await call("get", { id: 2, note: "x" });
    await flush();
    expect(named("things.get").attributes["user.id"]).toBe("7");
  });

  it("records operation durations by contract, operation and outcome", async () => {
    const { call } = await setup();
    await call("get", { id: 3, note: "x" });
    await call("remove", { id: 404 });
    const { resourceMetrics } = await reader.collect();
    const metric = resourceMetrics.scopeMetrics.flatMap((s) => s.metrics).find((m) => m.descriptor.name === "hakeee.operation.duration")!;
    const points = metric.dataPoints.map((p) => p.attributes);
    expect(points).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ "hakeee.operation": "get", "hakeee.outcome": "ok" }),
        expect.objectContaining({ "hakeee.operation": "remove", "hakeee.outcome": "not-found" }),
      ]),
    );
  });

  it("gives each SQLite statement inside a request a span named by its summary, without values", async () => {
    const { call } = await setup();
    await call("get", { id: 4, note: "x" });
    await flush();
    const statement = spans().find((s) => s.attributes["db.system.name"] === "sqlite")!;
    expect(statement.name).toBe("SELECT");
    expect(statement.kind).toBe(SpanKind.CLIENT);
    expect(parentOf(statement)).toBe(named("things.get").spanContext().spanId);
    expect(JSON.stringify([statement.name, statement.attributes])).not.toContain("hunter2");
  });

  it("leaves statements outside any request (job polling) untraced", async () => {
    const { host } = await setup();
    await host.jobs.runDue();
    await flush();
    expect(spans().filter((s) => s.attributes["db.system.name"] === "sqlite")).toEqual([]);
  });
});

describe("querySummary", () => {
  it("names the operation and the first table", () => {
    expect(querySummary('select "id", "text" from "notes_note" where "org_id" = ?')).toBe("SELECT notes_note");
    expect(querySummary("INSERT INTO __module_jobs (module) VALUES (?)")).toBe("INSERT __module_jobs");
    expect(querySummary('update "tasks_task" set "done" = ? where "id" = ?')).toBe("UPDATE tasks_task");
    expect(querySummary("CREATE TABLE IF NOT EXISTS audit_event (id INTEGER)")).toBe("CREATE audit_event");
    expect(querySummary("/* x */ PRAGMA table_info(x)")).toBe("PRAGMA");
  });
});
