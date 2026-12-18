import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import type { ClickHouse } from "./clickhouse.js";
import { createClickHouse } from "./clickhouse.js";
import { telemetryContract } from "./contract.js";
import type { Compiled } from "./query.js";
import { createTelemetryServer } from "./server.js";

/** A store that answers from a list of canned results and remembers what it was asked. */
function fakeStore(results: unknown[][]) {
  const asked: Compiled[] = [];
  const store: ClickHouse = {
    async rows<T>(query: Compiled) {
      asked.push(query);
      return (results.shift() ?? []) as T[];
    },
  };
  return { store, asked };
}

function setup(results: unknown[][], options: { orgAttribute?: string } = {}) {
  const { store, asked } = fakeStore(results);
  const t = createTestHost([createTelemetryServer({ clickhouse: store, ...options })]);
  return { ...t, telemetry: t.host.client(telemetryContract), asked };
}

describe("telemetry", () => {
  it("lists hosts with their spans' health and their log errors, newest first", async () => {
    const { telemetry, as } = setup([
      [{ name: "demo", services: ["demo", "demo-web"], spans: 120, requests: 30, errors: 2, p95Ms: 12.5, lastSeen: "2026-12-17 15:00:00" }],
      [
        { name: "demo", logLines: 40, logErrors: 3, lastSeen: "2026-12-17 15:01:00" },
        { name: "atlas", logLines: 5, logErrors: 0, lastSeen: "2026-12-17 15:02:00" },
      ],
      // Requests per 30 s for the last 15 minutes: the newest bucket holds now.
      [{ name: "demo", start: Math.floor(Date.now() / 30_000) * 30_000, n: 7 }],
    ]);
    const { hosts, trendStepMs } = await telemetry.queries.hosts(as(1), { range: { last: "15m" } });
    expect(hosts.map((h) => [h.name, h.requests, h.errors, h.logErrors, h.lastSeen])).toEqual([
      ["atlas", 0, 0, 0, "2026-12-17 15:02:00"],
      ["demo", 30, 2, 3, "2026-12-17 15:01:00"],
    ]);
    expect(trendStepMs).toBe(30_000);
    expect(hosts[1]!.trend.at(-1)).toBe(7);
    expect(hosts[1]!.trend.slice(0, -1).every((n) => n === 0)).toBe(true);
    expect(hosts[0]!.trend.every((n) => n === 0)).toBe(true);
  });

  it("searches and returns the SQL that ran", async () => {
    const { telemetry, as, asked } = setup([
      [
        {
          time: "t",
          traceId: "a",
          spanId: "b",
          parentSpanId: "",
          service: "demo",
          name: "notes.list",
          kind: "Internal",
          durationMs: 1,
          status: "Unset",
          host: "demo",
        },
      ],
    ]);
    const result = await telemetry.queries.search(as(1), { signal: "traces", where: { key: "name", op: "=", value: "notes.list" } });
    expect(result.spans).toHaveLength(1);
    expect(result.sql).toContain("SpanName = {p1:String}");
    expect(asked[0]!.params.p1).toBe("notes.list");
  });

  it("refuses a query it can't compile, naming what's wrong", async () => {
    const { telemetry, as } = setup([]);
    await expect(telemetry.queries.search(as(1), { signal: "logs", where: { key: "duration", op: ">", value: 5 } })).rejects.toThrow(/unknown key "duration"/);
  });

  it("counts matches per bucket, every bucket of the range there", async () => {
    const step = 60_000;
    const latest = Math.floor(Date.now() / step) * step;
    const { telemetry, as } = setup([[{ start: latest, count: 5, errors: 1 }]]);
    const { stepMs, buckets } = await telemetry.queries.series(as(1), { signal: "traces", range: { last: "1h" } });
    expect(stepMs).toBe(step);
    expect(buckets.length).toBeGreaterThanOrEqual(60);
    expect(buckets.at(-1)).toEqual({ start: latest, count: 5, errors: 1 });
    expect(buckets.slice(0, -1).every((b) => b.count === 0)).toBe(true);
  });

  it("maps who calls whom, adding the peers that send no spans as external", async () => {
    const { telemetry, as } = setup([
      [
        { from: "demo-web", to: "demo", external: 0, calls: 195, errors: 2, p95Ms: 31 },
        { from: "demo", to: "sqlite", external: 1, calls: 9159, errors: 0, p95Ms: 0.1 },
      ],
      [{ name: "demo", requests: 380, errors: 2, p95Ms: 11 }],
    ]);
    const map = await telemetry.queries.serviceMap(as(1), { range: { last: "1h" } });
    expect(map.nodes).toEqual([
      { name: "demo", external: false, requests: 380, errors: 2, p95Ms: 11 },
      { name: "demo-web", external: false, requests: 0, errors: 0, p95Ms: null },
      { name: "sqlite", external: true, requests: 0, errors: 0, p95Ms: null },
    ]);
    expect(map.edges[1]).toEqual({ from: "demo", to: "sqlite", calls: 9159, errors: 0, p95Ms: 0.1 });
  });

  it("groups matches, turning the store's nulls and NaNs into nulls", async () => {
    const { telemetry, as } = setup([
      [{ value: "notes.list", count: 12, errors: 1, avgMs: 3, p50Ms: 2, p95Ms: 9.5, maxMs: 12, sample: "", first: "a", latest: "b", latestTrace: "t" }],
      [{ value: "ERROR", count: 3, errors: 3, avgMs: null, p50Ms: null, p95Ms: null, maxMs: null, sample: "boom", first: "a", latest: "b", latestTrace: "" }],
    ]);
    const spans = await telemetry.queries.aggregate(as(1), { signal: "traces", by: "name" });
    expect(spans.rows[0]).toMatchObject({ value: "notes.list", count: 12, errors: 1, p95Ms: 9.5, latestTrace: "t" });
    expect(spans.sql).toContain("GROUP BY value");
    const logs = await telemetry.queries.aggregate(as(1), { signal: "logs", by: "severity" });
    expect(logs.rows[0]).toMatchObject({ value: "ERROR", p95Ms: null, sample: "boom" });
  });

  it("offers each facet key's top values, leaving out empty ones", async () => {
    const { telemetry, as } = setup([
      [
        { key: "host", value: "demo", count: 9 },
        { key: "severity", value: "", count: 4 },
        { key: "severity", value: "ERROR", count: 2 },
      ],
      // The state facets: keys as stored, sorted by the server.
      [
        { key: "client.app.session.logged_in", value: "true", count: 4 },
        { key: "app.vault.unlocked", value: "false", count: 3 },
        { key: "app.vault.unlocked", value: "true", count: 1 },
      ],
    ]);
    const { facets } = await telemetry.queries.facets(as(1), { signal: "logs" });
    expect(facets).toEqual([
      { key: "host", values: [{ value: "demo", count: 9 }] },
      { key: "service", values: [] },
      { key: "severity", values: [{ value: "ERROR", count: 2 }] },
      {
        key: "attr.app.vault.unlocked",
        values: [
          { value: "false", count: 3 },
          { value: "true", count: 1 },
        ],
      },
      { key: "attr.client.app.session.logged_in", values: [{ value: "true", count: 4 }] },
    ]);
  });

  it("adds the lines the trace's hosts wrote while it ran, without a trace id", async () => {
    const span = {
      time: "t",
      startMs: 1_000_000,
      traceId: "x",
      spanId: "a",
      parentSpanId: "",
      service: "demo",
      name: "n",
      kind: "Server",
      durationMs: 50,
      status: "Unset",
      statusMessage: "",
      host: "it's",
      attributes: {},
      resource: {},
    };
    const { telemetry, as, asked } = setup([
      [span],
      [],
      [{ time: "t", traceId: "", spanId: "", service: "demo", severity: "ERROR", body: "boom", host: "it's" }],
    ]);
    const trace = await telemetry.queries.trace(as(1), { traceId: "0af7651916cd43dd8448eb211c80319c" });
    expect(trace.nearby.map((l) => l.body)).toEqual(["boom"]);
    expect(asked[2]!.sql).toContain("TraceId = '' AND has({hosts:Array(String)}");
    expect(asked[2]!.params).toEqual({ from: 999_000, to: 1_001_050, hosts: "['it\\'s']" });
  });

  it("reads one trace within its own time window", async () => {
    const { telemetry, as, asked } = setup([[], []]);
    await telemetry.queries.trace(as(1), { traceId: "0af7651916cd43dd8448eb211c80319c" });
    expect(asked[0]!.sql).toContain("otel_traces_trace_id_ts");
    expect(asked[0]!.params.trace).toBe("0af7651916cd43dd8448eb211c80319c");
    await expect(telemetry.queries.trace(as(1), { traceId: "nope" })).rejects.toThrow();
  });

  it("scopes every query to the caller's org when rows carry one", async () => {
    const { telemetry, as, asked } = setup([[], [], [], [], []], { orgAttribute: "lantern.org" });
    await telemetry.queries.hosts(as(1, 7), {});
    await telemetry.queries.search(as(1, 7), { signal: "logs" });
    await telemetry.queries.series(as(1, 7), { signal: "traces" });
    await telemetry.queries.serviceMap(as(1, 7), {});
    await telemetry.queries.aggregate(as(1, 7), { signal: "traces", by: "name" });
    await telemetry.queries.facets(as(1, 7), { signal: "traces" });
    await telemetry.queries.trace(as(1, 7), { traceId: "0af7651916cd43dd8448eb211c80319c" });
    expect(asked).toHaveLength(12);
    for (const query of asked) {
      expect(query.sql).toContain("ResourceAttributes[{scope_key:String}] = {scope_org:String}");
      expect(query.params).toMatchObject({ scope_key: "lantern.org", scope_org: "7" });
    }
  });
});

describe("createClickHouse", () => {
  it("posts the SQL with parameters and reads JSON rows", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const store = createClickHouse({
      url: "http://ch:8123/",
      user: "lantern_ro",
      password: "pw",
      fetch: async (url, init) => {
        seen = { url: String(url), init: init! };
        return new Response(JSON.stringify({ data: [{ n: 1 }] }));
      },
    });
    expect(await store.rows({ sql: "SELECT {p0:UInt64} AS n", params: { p0: 1 } })).toEqual([{ n: 1 }]);
    expect(seen!.url).toMatch(/^http:\/\/ch:8123\/\?database=otel&/);
    expect(seen!.url).toContain("param_p0=1");
    expect(seen!.init.headers).toMatchObject({ "X-ClickHouse-User": "lantern_ro", "X-ClickHouse-Key": "pw" });
  });

  it("turns refusals and outages into operation errors", async () => {
    const refusing = createClickHouse({
      url: "http://ch",
      user: "u",
      password: "p",
      fetch: async () => new Response("Code: 62. Syntax error\nmore", { status: 400 }),
    });
    await expect(refusing.rows({ sql: "x", params: {} })).rejects.toThrow("the telemetry store refused the query: Code: 62. Syntax error");
    const locked = createClickHouse({
      url: "http://ch",
      user: "lantern_ro",
      password: "wrong",
      fetch: async () => new Response("Code: 516. DB::Exception: lantern_ro: Authentication failed", { status: 403 }),
    });
    const refused = (await locked.rows({ sql: "x", params: {} }).catch((error: unknown) => error)) as Error & { status: number };
    expect(refused).toMatchObject({ status: 503, message: expect.stringContaining("doesn't let lantern_ro read") });
    expect(refused.message).not.toContain("Authentication failed");
    const down = createClickHouse({
      url: "http://ch",
      user: "u",
      password: "p",
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(down.rows({ sql: "x", params: {} })).rejects.toThrow("isn't reachable");
  });
});

// Against a real store: LANTERN_CLICKHOUSE_PASSWORD (lantern_ro's) and optionally LANTERN_CLICKHOUSE_URL.
const live = process.env.LANTERN_CLICKHOUSE_PASSWORD;
describe.skipIf(!live)("against ClickHouse", () => {
  it("runs every query the module makes", async () => {
    const store = createClickHouse({ url: process.env.LANTERN_CLICKHOUSE_URL ?? "http://127.0.0.1:8123", user: "lantern_ro", password: live! });
    const t = createTestHost([createTelemetryServer({ clickhouse: store })]);
    const telemetry = t.host.client(telemetryContract);
    const { hosts } = await telemetry.queries.hosts(t.as(1), { range: { last: "1d" } });
    expect(Array.isArray(hosts)).toBe(true);
    const { spans } = await telemetry.queries.search(t.as(1), { signal: "traces", range: { last: "1d" }, limit: 5 });
    await telemetry.queries.search(t.as(1), { signal: "logs", range: { last: "1d" }, where: { key: "severity", op: "=", value: "ERROR" }, limit: 5 });
    const series = await telemetry.queries.series(t.as(1), { signal: "traces", range: { last: "1d" } });
    const map = await telemetry.queries.serviceMap(t.as(1), { range: { last: "1d" } });
    const ops = await telemetry.queries.aggregate(t.as(1), { signal: "traces", by: "name", order: "p95", range: { last: "1d" } });
    expect(ops.rows.every((r) => r.p95Ms === null || r.p95Ms >= 0)).toBe(true);
    await telemetry.queries.aggregate(t.as(1), { signal: "logs", by: "attr.log.file.name", range: { last: "1d" } });
    const { facets } = await telemetry.queries.facets(t.as(1), { signal: "traces", range: { last: "1d" } });
    expect(facets.map((f) => f.key)).toEqual(["host", "service", "name", "status", "kind"]);
    expect(map.nodes.length).toBeGreaterThanOrEqual(new Set(map.edges.flatMap((e) => [e.from, e.to])).size);
    expect(series.buckets.reduce((sum, b) => sum + b.count, 0)).toBeGreaterThanOrEqual(spans.length);
    if (spans[0]) {
      const trace = await telemetry.queries.trace(t.as(1), { traceId: spans[0].traceId });
      expect(trace.spans.length).toBeGreaterThan(0);
      expect(typeof trace.spans[0]!.attributes).toBe("object");
      expect(Array.isArray(trace.nearby)).toBe(true);
    }
  });
});
