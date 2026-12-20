import { describe, expect, it } from "vitest";
import {
  compileAggregate,
  compileFacets,
  compileStateFacets,
  compileFilter,
  compileRange,
  compileSearch,
  compileSeries,
  compileServiceMap,
  formatQueryText,
  Params,
  parseQueryText,
  QueryError,
  stepFor,
} from "./query.js";

describe("compileAggregate sums", () => {
  it("adds up numbers per group and can sort by the first", () => {
    const { sql, params } = compileAggregate({ signal: "logs", by: "attr.model", sum: ["attr.cost_usd", "attr.input_tokens"], order: "sum" });
    expect(sql).toContain(
      "map({p2:String}, sum(toFloat64OrZero(toString(LogAttributes[{p3:String}]))), {p4:String}, sum(toFloat64OrZero(toString(LogAttributes[{p5:String}])))) AS sums",
    );
    expect(sql).toContain("ORDER BY sums[{p6:String}] DESC");
    expect(params).toMatchObject({ p2: "attr.cost_usd", p3: "cost_usd", p6: "attr.cost_usd" });
    expect(() => compileAggregate({ signal: "logs", by: "attr.model", order: "sum" })).toThrow(/needs a key/);
  });
});

describe("compileSearch", () => {
  it("compiles a trace search with every value as a parameter", () => {
    const { sql, params } = compileSearch({
      signal: "traces",
      range: { last: "15m" },
      where: {
        and: [
          { key: "service", op: "=", value: "demo" },
          { key: "duration", op: ">", value: 250 },
          { key: "attr.http.route", op: "~", value: "rules" },
        ],
      },
      limit: 50,
    });
    expect(sql).toContain("FROM otel_traces");
    expect(sql).toContain("Timestamp >= now64(9) - toIntervalSecond({p0:UInt64})");
    expect(sql).toContain("ServiceName = {p1:String}");
    expect(sql).toContain("Duration > {p2:UInt64}");
    expect(sql).toContain("positionCaseInsensitiveUTF8(SpanAttributes[{p3:String}], {p4:String}) > 0");
    expect(sql).toMatch(/ORDER BY Timestamp DESC\nLIMIT 50$/);
    expect(params).toEqual({ p0: 900, p1: "demo", p2: 250_000_000, p3: "http.route", p4: "rules" });
  });

  it("brings asked-for fields along as one map per row", () => {
    const { sql, params } = compileSearch({ signal: "traces", fields: ["attr.check.package", "message", "resource.vcs.ref.head.revision"] });
    expect(sql).toContain(
      "map({p1:String}, toString(SpanAttributes[{p2:String}]), {p3:String}, toString(StatusMessage), {p4:String}, toString(ResourceAttributes[{p5:String}])) AS fields",
    );
    expect(params).toMatchObject({
      p1: "attr.check.package",
      p2: "check.package",
      p3: "message",
      p4: "resource.vcs.ref.head.revision",
      p5: "vcs.ref.head.revision",
    });
    expect(() => compileSearch({ signal: "traces", fields: ["nope"] })).toThrow(/unknown key "nope"/);
  });

  it("keeps hostile values and attribute names out of the SQL text", () => {
    const evil = "x' OR 1=1 --";
    const { sql, params } = compileSearch({ signal: "logs", where: { key: `resource.${evil}`, op: "=", value: evil } });
    expect(sql).not.toContain(evil);
    expect(Object.values(params)).toContain(evil);
  });

  it("searches logs by severity and words in the body", () => {
    const { sql } = compileSearch({
      signal: "logs",
      where: {
        and: [
          { key: "severity", op: "=", value: "ERROR" },
          { key: "body", op: "!~", value: "healthcheck" },
        ],
      },
    });
    expect(sql).toContain("FROM otel_logs");
    expect(sql).toContain("SeverityText = {p1:String}");
    expect(sql).toContain("positionCaseInsensitiveUTF8(Body, {p2:String}) = 0");
  });

  it("adds the caller's scope after the filters", () => {
    const { sql } = compileSearch({ signal: "traces" }, ["ResourceAttributes['lantern.org'] = {org:String}"]);
    expect(sql).toContain("AND ResourceAttributes['lantern.org'] = {org:String}");
  });
});

describe("compileFilter", () => {
  it("refuses unknown keys, naming the known ones", () => {
    expect(() => compileFilter("logs", { key: "duration", op: ">", value: 1 }, new Params())).toThrow(/unknown key "duration" for logs; known: service/);
  });

  it("checks numbers and operators that need a value", () => {
    expect(() => compileFilter("traces", { key: "duration", op: ">", value: "slow" }, new Params())).toThrow(QueryError);
    expect(() => compileFilter("traces", { key: "duration", op: "~", value: 1 }, new Params())).toThrow(QueryError);
    expect(() => compileFilter("traces", { key: "name", op: "=" }, new Params())).toThrow(/needs a value/);
  });

  it("asks whether an attribute is there", () => {
    const params = new Params();
    expect(compileFilter("traces", { key: "attr.error.type", op: "exists" }, params)).toBe("mapContains(SpanAttributes, {p1:String})");
  });
});

describe("compileRange", () => {
  it("takes a window back from now, or between two times", () => {
    const params = new Params();
    expect(compileRange({ last: "2d" }, params)).toContain("{p0:UInt64}");
    expect(params.values.p0).toBe(172_800);
    expect(compileRange({ from: "2026-12-17T10:00:00Z", to: "2026-12-17T11:00:00Z" }, params)).toBe(
      "Timestamp >= parseDateTime64BestEffort({p1:String}, 9) AND Timestamp < parseDateTime64BestEffort({p2:String}, 9)",
    );
  });

  it("goes back at most 400 days", () => {
    expect(() => compileRange({ last: "500d" }, new Params())).toThrow(QueryError);
  });
});

describe("parseQueryText", () => {
  it("reads filters, quoted values, has: and free words", () => {
    expect(parseQueryText("traces", 'service=demo duration>1.5s attr.http.route~rules has:attr.error.type "timed out" -healthcheck status!="Ok"')).toEqual({
      and: [
        { key: "service", op: "=", value: "demo" },
        { key: "duration", op: ">", value: 1500 },
        { key: "attr.http.route", op: "~", value: "rules" },
        { key: "attr.error.type", op: "exists" },
        { key: "name", op: "~", value: "timed out" },
        { key: "name", op: "!~", value: "healthcheck" },
        { key: "status", op: "!=", value: "Ok" },
      ],
    });
    expect(parseQueryText("logs", "severity=ERROR mailbox")).toEqual({
      and: [
        { key: "severity", op: "=", value: "ERROR" },
        { key: "body", op: "~", value: "mailbox" },
      ],
    });
    expect(parseQueryText("logs", "   ")).toEqual({ and: [] });
    expect(parseQueryText("logs", "severity=ERROR")).toEqual({ key: "severity", op: "=", value: "ERROR" });
  });

  it("reads OR and parentheses, grouping a parenthesized single condition", () => {
    expect(parseQueryText("traces", "host=demo (status=Error OR status=Unset) duration>1s")).toEqual({
      and: [
        { key: "host", op: "=", value: "demo" },
        {
          or: [
            { key: "status", op: "=", value: "Error" },
            { key: "status", op: "=", value: "Unset" },
          ],
        },
        { key: "duration", op: ">", value: 1000 },
      ],
    });
    // Adjacent conditions bind tighter: a b OR c is (a AND b) OR c.
    expect(parseQueryText("traces", "service=demo status=Error OR service=atlas")).toEqual({
      or: [
        {
          and: [
            { key: "service", op: "=", value: "demo" },
            { key: "status", op: "=", value: "Error" },
          ],
        },
        { key: "service", op: "=", value: "atlas" },
      ],
    });
    expect(parseQueryText("traces", "(status=Error)")).toEqual({ and: [{ key: "status", op: "=", value: "Error" }] });
    expect(() => parseQueryText("traces", "(status=Error")).toThrow(/missing \)/);
    expect(() => parseQueryText("traces", "status=Error OR")).toThrow(/OR needs/);
    expect(() => parseQueryText("traces", "status=Error)")).toThrow(/unexpected/);
  });

  it("refuses a duration it can't read", () => {
    expect(() => parseQueryText("traces", "duration>slow")).toThrow(QueryError);
  });

  it("writes expressions back as text it reads again", () => {
    const where = parseQueryText("traces", 'host=demo duration>250 "a b" has:attr.x');
    expect(formatQueryText(where)).toBe('host=demo duration>250ms name~"a b" has:attr.x');
    expect(parseQueryText("traces", formatQueryText(where))).toEqual(where);
    const grouped = parseQueryText("traces", "host=demo (status=Error OR status=Unset) duration>1s");
    expect(formatQueryText(grouped)).toBe("host=demo (status=Error OR status=Unset) duration>1000ms");
    expect(parseQueryText("traces", formatQueryText(grouped))).toEqual(grouped);
  });
});

describe("compileExpr through compileSearch", () => {
  it("compiles an OR group parenthesized, every value still a parameter", () => {
    const { sql, params } = compileSearch({
      signal: "traces",
      range: { last: "15m" },
      where: parseQueryText("traces", "host=demo (status=Error OR duration>1s)"),
    });
    expect(sql).toContain("ServiceName) = {p1:String}");
    expect(sql).toContain("(StatusCode = {p2:String} OR Duration > {p3:UInt64})");
    expect(params).toMatchObject({ p0: 900, p1: "demo", p2: "Error", p3: 1_000_000_000 });
  });

  it("refuses more than 20 conditions", () => {
    const many = { and: Array.from({ length: 21 }, () => ({ key: "service", op: "=", value: "demo" })) };
    expect(() => compileSearch({ signal: "traces", where: many })).toThrow(/at most 20 conditions/);
  });
});

describe("compileSeries", () => {
  it("cuts the range into clean, epoch-aligned steps and counts failures per signal", () => {
    const now = Date.UTC(2026, 11, 17, 14, 7, 30);
    const { sql, params, stepMs, starts } = compileSeries(
      { signal: "traces", range: { last: "1h" }, where: { key: "service", op: "=", value: "demo" } },
      [],
      now,
    );
    expect(stepMs).toBe(60_000);
    expect(starts[0]).toBe(Date.UTC(2026, 11, 17, 13, 7));
    expect(starts.at(-1)).toBe(Date.UTC(2026, 11, 17, 14, 7));
    expect(starts).toHaveLength(61);
    expect(sql).toContain("intDiv(toUnixTimestamp64Milli(Timestamp), {p2:UInt64}) * {p2:UInt64} AS start");
    expect(sql).toContain("countIf(StatusCode = 'Error') AS errors");
    expect(params).toMatchObject({ p0: 3600, p1: "demo", p2: 60_000 });
    expect(compileSeries({ signal: "logs", range: { last: "1h" } }, [], now).sql).toContain("countIf(SeverityNumber >= 17)");
  });

  it("picks the next clean step", () => {
    expect([15 * 60_000, 3_600_000, 86_400_000, 7 * 86_400_000].map((span) => stepFor(span, 60))).toEqual([15_000, 60_000, 1_800_000, 3 * 3_600_000]);
  });
});

describe("compileServiceMap", () => {
  it("joins calls to the requests they started, scoped on both sides, and caps the range at a day", () => {
    const { edges, nodes } = compileServiceMap({ last: "1h" }, ["ResourceAttributes['lantern.org'] = {org:String}"]);
    expect(edges.sql).toContain("LEFT JOIN");
    expect(edges.sql).toContain("ON s.TraceId = c.TraceId AND s.ParentSpanId = c.SpanId");
    expect(edges.sql.match(/lantern\.org/g)).toHaveLength(2);
    expect(edges.params).toEqual({ p0: 3600, p1: 3600 });
    expect(nodes.sql).toContain("GROUP BY name");
    expect(() => compileServiceMap({ last: "2d" })).toThrow(/at most a day/);
  });
});

describe("compileAggregate", () => {
  it("groups spans by a key with counts, failures, timings and the latest trace, biggest first", () => {
    const { sql, params } = compileAggregate({ signal: "traces", by: "attr.http.route", order: "p95", where: { key: "host", op: "=", value: "demo" } });
    expect(sql).toContain("SELECT toString(SpanAttributes[{p0:String}]) AS value, count() AS count, countIf(StatusCode = 'Error') AS errors");
    expect(sql).toContain("quantile(0.95)(Duration) / 1e6 AS p95Ms");
    expect(sql).toContain("argMax(TraceId, Timestamp) AS latestTrace");
    expect(sql).toMatch(/GROUP BY value ORDER BY p95Ms DESC, count DESC LIMIT 100$/);
    expect(params).toMatchObject({ p0: "http.route", p1: 3600, p2: "demo" });
  });

  it("groups log lines with the latest line's text, and refuses an unknown key", () => {
    const { sql } = compileAggregate({ signal: "logs", by: "severity" });
    expect(sql).toContain("argMax(substring(Body, 1, 300), Timestamp) AS sample");
    expect(sql).toContain("countIf(SeverityNumber >= 17)");
    expect(() => compileAggregate({ signal: "logs", by: "duration" })).toThrow(/unknown key "duration"/);
  });
});

describe("compileFacets", () => {
  it("counts the top values of each facet key in one pass", () => {
    const { sql, params } = compileFacets({ signal: "logs", where: { key: "severity", op: "=", value: "ERROR" } });
    expect(sql).toContain("ARRAY JOIN [({p0:String}, toString(");
    expect(sql).toContain("LIMIT 8 BY key");
    expect(Object.values(params).slice(0, 3)).toEqual(["host", "service", "severity"]);
    expect(sql).toContain("SeverityText = {p4:String}");
  });
});

describe("compileStateFacets", () => {
  it("finds the app's state among the attributes, own and the caller's, without naming keys", () => {
    const { sql, params } = compileStateFacets({ signal: "traces" });
    expect(sql).toContain("ARRAY JOIN arrayFilter(x -> startsWith(x, {p1:String}) OR startsWith(x, {p2:String}), mapKeys(SpanAttributes)) AS k");
    expect(sql).toContain("SpanAttributes[k] AS value");
    expect(sql).toMatch(/LIMIT 8 BY key LIMIT 96$/);
    expect(params).toMatchObject({ p1: "app.", p2: "client.app." });
    expect(compileStateFacets({ signal: "logs" }).sql).toContain("mapKeys(LogAttributes)");
  });
});
