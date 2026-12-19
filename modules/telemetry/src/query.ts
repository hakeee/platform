/**
 * The query model every reader shares (web UI, MCP server, CLI), compiled to ClickHouse SQL
 * over the OpenTelemetry exporter's tables (`otel_traces`, `otel_logs`).
 *
 * A query's conditions are an expression tree — a filter, or an `and`/`or` group of them,
 * nested as deep as the parentheses in the text syntax (`host=demo (status=Error OR duration>1s)`).
 * The search page's filter builder edits the same tree the text box writes.
 *
 * Nothing a caller sends is ever spliced into SQL: values and attribute names travel as
 * typed query parameters (`{p0:String}`), keys are looked up in a fixed list, and numbers are
 * checked before they're used. Every compiled query keeps its SQL, so a reader can see and
 * reuse what ran.
 */
import { z } from "zod";

export const signals = ["traces", "logs"] as const;
export type Signal = (typeof signals)[number];

export const ops = ["=", "!=", "~", "!~", ">", "<", "exists"] as const;

export const filter = z.object({
  /** A known key (`service`, `name`, `status`, `duration`, `severity`, `body`, `host`, `trace`), `attr.<name>` or `resource.<name>`. */
  key: z.string().min(1).max(200),
  op: z.enum(ops),
  value: z.union([z.string().max(2000), z.number()]).optional(),
});
export type Filter = z.infer<typeof filter>;

/** A search expression: one filter, or a group joined by `and`/`or` (nested groups are the builder's layers). */
export type Expr = Filter | { and: Expr[] } | { or: Expr[] };
export type ExprGroup = { and: Expr[] } | { or: Expr[] };

export const expr: z.ZodType<Expr> = z.lazy(() => z.union([filter, z.object({ and: z.array(expr).max(50) }), z.object({ or: z.array(expr).max(50) })]));

export const isGroup = (e: Expr): e is ExprGroup => "and" in e || "or" in e;
export function isEmptyGroup(e: Expr): boolean {
  if (!isGroup(e)) return false;
  return "and" in e ? e.and.length === 0 : e.or.length === 0;
}

/**
 * The tree with empty groups dropped. Structure is otherwise kept exactly: a group the writer
 * (or the builder) put there stays a group, so layers round-trip through the text syntax.
 */
export function simplifyExpr(e: Expr): Expr {
  if (!isGroup(e)) return e;
  if ("and" in e) return { and: e.and.map(simplifyExpr).filter((k) => !isEmptyGroup(k)) };
  return { or: e.or.map(simplifyExpr).filter((k) => !isEmptyGroup(k)) };
}

/** Pruning for the builder's edits: same as `simplifyExpr`, which keeps the layers a group puts there. */
export const pruneEmptyExpr = simplifyExpr;

/** Every filter in the tree, in order. */
export function conditionsOf(e: Expr): Filter[] {
  if (!isGroup(e)) return [e];
  return ("and" in e ? e.and : e.or).flatMap(conditionsOf);
}

/**
 * The root `and` layer with one key's `=` filter replaced (or cleared, with `null`): the facet
 * chips and grouped-view drill-downs work here. A non-`and` root is kept whole as a subgroup.
 */
export function replaceRootFilter(e: Expr, key: string, value: string | null): Expr {
  const cond: Filter = { key, op: "=", value: value ?? "" };
  if (isGroup(e) && "and" in e) {
    const rest = e.and.filter((c) => !(conditionsOf(c).length === 1 && !isGroup(c) && c.key === key && c.op === "="));
    return simplifyExpr({ and: value === null ? rest : [...rest, cond] });
  }
  return simplifyExpr({ and: value === null || isEmptyGroup(e) ? [e].filter(() => !isEmptyGroup(e)) : [e, cond] });
}

export const range = z.union([
  z.object({ last: z.string().regex(/^\d{1,5}[smhd]$/) }),
  z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }).optional() }),
]);
export type Range = z.infer<typeof range>;

export const query = z.object({
  signal: z.enum(signals),
  range: range.default({ last: "1h" }),
  where: expr.default({ and: [] }),
  limit: z.number().int().min(1).max(1000).default(100),
  /** Search only: keys (`attr.x`, `resource.x`, `message`, …) whose values each row brings along in `fields`. */
  fields: z.array(z.string().min(1).max(200)).max(12).optional(),
});
export type Query = z.input<typeof query>;

export interface Compiled {
  sql: string;
  params: Record<string, string | number>;
}

/** Builds parameters as it goes: `p("x")` returns `{p0:String}` and remembers the value. */
export class Params {
  readonly values: Record<string, string | number> = {};
  private next = 0;
  add(value: string | number, type: "String" | "UInt64" | "Float64" | "DateTime64(9)" = "String"): string {
    const name = `p${this.next++}`;
    this.values[name] = value;
    return `{${name}:${type}}`;
  }
}

/** What a host is: `service.namespace` (devhost's name for a dev server, the app for a deployed one), else the service. */
export const HOST = "if(ResourceAttributes['service.namespace'] != '', ResourceAttributes['service.namespace'], ServiceName)";

/** A time as UTC ISO 8601 with microseconds (the server's own time zone would be ambiguous in a browser). */
export const iso = (column: string) => `formatDateTime(${column}, '%Y-%m-%dT%H:%i:%S.%fZ', 'UTC')`;

/** Columns a key may name, per signal. Durations are asked for in milliseconds. */
const columns: Record<Signal, Record<string, { sql: string; kind: "text" | "durationMs" | "lowcard" }>> = {
  traces: {
    service: { sql: "ServiceName", kind: "lowcard" },
    name: { sql: "SpanName", kind: "lowcard" },
    kind: { sql: "SpanKind", kind: "lowcard" },
    status: { sql: "StatusCode", kind: "lowcard" },
    duration: { sql: "Duration", kind: "durationMs" },
    trace: { sql: "TraceId", kind: "text" },
    span: { sql: "SpanId", kind: "text" },
    parent: { sql: "ParentSpanId", kind: "text" },
    message: { sql: "StatusMessage", kind: "text" },
    host: { sql: HOST, kind: "text" },
    namespace: { sql: "ResourceAttributes['service.namespace']", kind: "text" },
  },
  logs: {
    service: { sql: "ServiceName", kind: "lowcard" },
    severity: { sql: "SeverityText", kind: "lowcard" },
    body: { sql: "Body", kind: "text" },
    trace: { sql: "TraceId", kind: "text" },
    span: { sql: "SpanId", kind: "text" },
    host: { sql: HOST, kind: "text" },
    namespace: { sql: "ResourceAttributes['service.namespace']", kind: "text" },
  },
};
/** The keys a signal knows besides `attr.<name>` and `resource.<name>`. */
export const keysOf = (signal: Signal): string[] => Object.keys(columns[signal]);
const attributeMap: Record<Signal, string> = { traces: "SpanAttributes", logs: "LogAttributes" };
export const tableOf: Record<Signal, string> = { traces: "otel_traces", logs: "otel_logs" };

export class QueryError extends Error {}

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 };

/** `{ last: "15m" }` → a lower bound; `{ from, to }` → both. Times as DateTime64 parameters. */
export function compileRange(r: Range, params: Params, column = "Timestamp"): string {
  if ("last" in r) {
    const seconds = Number(r.last.slice(0, -1)) * UNIT_SECONDS[r.last.slice(-1)]!;
    if (seconds > 400 * 86_400) throw new QueryError("ranges go back at most 400 days");
    return `${column} >= now64(9) - toIntervalSecond(${params.add(seconds, "UInt64")})`;
  }
  const from = `${column} >= parseDateTime64BestEffort(${params.add(r.from)}, 9)`;
  return r.to ? `${from} AND ${column} < parseDateTime64BestEffort(${params.add(r.to)}, 9)` : from;
}

/** What a key names, as SQL: a known column, or an attribute (`attr.x`, `resource.x`) looked up by parameter. */
export function columnOf(
  signal: Signal,
  key: string,
  params: Params,
): { sql: string; kind: "text" | "durationMs" | "lowcard"; map?: { name: string; key: string } } {
  if (key.startsWith("attr.") || key.startsWith("resource.")) {
    const resource = key.startsWith("resource.");
    const name = resource ? "ResourceAttributes" : attributeMap[signal];
    const mapKey = key.slice(resource ? "resource.".length : "attr.".length);
    if (!mapKey) throw new QueryError(`no attribute name in "${key}"`);
    return { sql: `${name}[${params.add(mapKey)}]`, kind: "text", map: { name, key: mapKey } };
  }
  const known = columns[signal][key];
  if (!known) throw new QueryError(`unknown key "${key}" for ${signal}; known: ${Object.keys(columns[signal]).join(", ")}, attr.<name>, resource.<name>`);
  return known;
}

/** One filter as a SQL condition. */
export function compileFilter(signal: Signal, f: Filter, params: Params): string {
  const { sql: column, kind, map } = columnOf(signal, f.key, params);
  const mapName = map?.name;
  const mapKey = map?.key;

  if (f.op === "exists") return mapName ? `mapContains(${mapName}, ${params.add(mapKey!)})` : `${column} != ''`;
  if (f.value === undefined) throw new QueryError(`"${f.key} ${f.op}" needs a value`);

  if (kind === "durationMs") {
    const ms = Number(f.value);
    if (!Number.isFinite(ms) || ms < 0) throw new QueryError("duration is a number of milliseconds");
    const ns = params.add(Math.round(ms * 1e6), "UInt64");
    if (f.op === ">") return `${column} > ${ns}`;
    if (f.op === "<") return `${column} < ${ns}`;
    if (f.op === "=") return `${column} = ${ns}`;
    if (f.op === "!=") return `${column} != ${ns}`;
    throw new QueryError(`duration can't use "${f.op}"`);
  }
  if (f.op === ">" || f.op === "<") {
    const n = Number(f.value);
    if (!Number.isFinite(n)) throw new QueryError(`"${f.op}" compares numbers`);
    return `toFloat64OrNull(toString(${column})) ${f.op} ${params.add(n, "Float64")}`;
  }
  const value = params.add(String(f.value));
  if (f.op === "=") return `${column} = ${value}`;
  if (f.op === "!=") return `${column} != ${value}`;
  if (f.op === "~") return `positionCaseInsensitiveUTF8(${column}, ${value}) > 0`;
  return `positionCaseInsensitiveUTF8(${column}, ${value}) = 0`;
}

/** An expression tree as a SQL condition: `and` joins bare, `or` joins parenthesized. */
export function compileExpr(signal: Signal, e: Expr, params: Params, depth = 0): string {
  if (depth > 10) throw new QueryError("the query nests too deep");
  if (!isGroup(e)) return compileFilter(signal, e, params);
  if ("and" in e) {
    if (e.and.length === 0) return "1 = 1";
    return e.and.map((c) => compileExpr(signal, c, params, depth + 1)).join(" AND ");
  }
  if (e.or.length === 0) return "1 = 0";
  return `(${e.or.map((c) => compileExpr(signal, c, params, depth + 1)).join(" OR ")})`;
}

/** Conditions for a query (range first), joined with AND. */
export function compileWhere(q: z.output<typeof query>, params: Params, extra: string[] = []): string {
  if (conditionsOf(q.where).length > 20) throw new QueryError("at most 20 conditions in a query");
  const rangeSql = compileRange(q.range, params);
  const exprSql = isEmptyGroup(q.where) ? undefined : compileExpr(q.signal, q.where, params);
  return [rangeSql, ...(exprSql ? [exprSql] : []), ...extra].join("\n  AND ");
}

/** The rows a search shows, newest first. */
export function compileSearch(input: Query, scope: string[] = []): Compiled {
  const q = query.parse(input);
  const params = new Params();
  const where = compileWhere(q, params, scope);
  const select =
    q.signal === "traces"
      ? `${iso("Timestamp")} AS time, TraceId AS traceId, SpanId AS spanId, ParentSpanId AS parentSpanId, ServiceName AS service,
  SpanName AS name, SpanKind AS kind, Duration / 1e6 AS durationMs, StatusCode AS status,
  ${HOST} AS host`
      : `${iso("Timestamp")} AS time, TraceId AS traceId, SpanId AS spanId, ServiceName AS service,
  SeverityText AS severity, substring(Body, 1, 2000) AS body, ${HOST} AS host`;
  // Asked-for values as one map per row, keys and values both parameters.
  const fields = q.fields?.length
    ? `,\n  map(${q.fields.map((key) => `${params.add(key)}, toString(${columnOf(q.signal, key, params).sql})`).join(", ")}) AS fields`
    : "";
  return {
    sql: `SELECT ${select}${fields}\nFROM ${tableOf[q.signal]}\nWHERE ${where}\nORDER BY Timestamp DESC\nLIMIT ${q.limit}`,
    params: params.values,
  };
}

export const seriesQuery = query.omit({ limit: true }).extend({
  /** About how many buckets to cut the range into; the step is the next clean one (1 s … 1 d). */
  buckets: z.number().int().min(10).max(200).default(60),
});
export type SeriesQuery = z.input<typeof seriesQuery>;

const STEPS_S = [1, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400];

/** The smallest clean step that cuts `spanMs` into at most `buckets` pieces. */
export function stepFor(spanMs: number, buckets: number): number {
  const wanted = spanMs / buckets;
  return (STEPS_S.find((s) => s * 1000 >= wanted) ?? STEPS_S[STEPS_S.length - 1]!) * 1000;
}

/** A range as epoch milliseconds, as of `now`. */
export function rangeMs(r: Range, now = Date.now()): { fromMs: number; toMs: number } {
  if ("last" in r) return { fromMs: now - Number(r.last.slice(0, -1)) * UNIT_SECONDS[r.last.slice(-1)]! * 1000, toMs: now };
  return { fromMs: Date.parse(r.from), toMs: r.to ? Date.parse(r.to) : now };
}

/** Every bucket start from the one holding `fromMs` to the one holding `toMs`. */
export function bucketStarts(fromMs: number, toMs: number, stepMs: number): number[] {
  const starts: number[] = [];
  for (let t = Math.floor(fromMs / stepMs) * stepMs; t <= toMs && starts.length < 1000; t += stepMs) starts.push(t);
  return starts;
}

/** What failed, per signal: spans with an error status, log lines at ERROR or worse. */
export const errorOf: Record<Signal, string> = { traces: "StatusCode = 'Error'", logs: "SeverityNumber >= 17" };

/** Matching rows counted per bucket (epoch-aligned), with how many of them failed. */
export function compileSeries(input: SeriesQuery, scope: string[] = [], now = Date.now()): Compiled & { stepMs: number; starts: number[] } {
  const q = seriesQuery.parse(input);
  const { fromMs, toMs } = rangeMs(q.range, now);
  const stepMs = stepFor(toMs - fromMs, q.buckets);
  const params = new Params();
  const where = compileWhere({ ...q, limit: 1 }, params, scope);
  const step = params.add(stepMs, "UInt64");
  return {
    sql: `SELECT intDiv(toUnixTimestamp64Milli(Timestamp), ${step}) * ${step} AS start, count() AS count, countIf(${errorOf[q.signal]}) AS errors
FROM ${tableOf[q.signal]}
WHERE ${where}
GROUP BY start ORDER BY start`,
    params: params.values,
    stepMs,
    starts: bucketStarts(fromMs, toMs, stepMs),
  };
}

/** What an alert measures over its window: how many matches, how many of them failed, or the spans' p95 in milliseconds. */
export const alertMeasures = ["count", "errors", "p95"] as const;
export type AlertMeasure = (typeof alertMeasures)[number];
/** How far back an alert looks on each check. */
export const alertWindows = ["5m", "15m", "1h", "6h", "1d"] as const;

/** The matches of a query over a range, measured once: count, failed, and (spans) p95 in milliseconds. */
export function compileMeasure(signal: Signal, where: Expr, r: Range, scope: string[] = []): Compiled {
  const q = query.parse({ signal, where, range: r });
  const params = new Params();
  const w = compileWhere(q, params, scope);
  const p95 = signal === "traces" ? "quantile(0.95)(Duration) / 1e6" : "0";
  return {
    sql: `SELECT count() AS count, countIf(${errorOf[signal]}) AS errors, ${p95} AS p95Ms
FROM ${tableOf[signal]}
WHERE ${w}`,
    params: params.values,
  };
}

export const aggregateOrders = ["count", "errors", "p95", "max", "latest"] as const;

export const aggregateQuery = query.omit({ limit: true }).extend({
  /** What to group by: a known key or an attribute (`name`, `attr.http.route`, `severity`). */
  by: z.string().min(1).max(200),
  /** Biggest first: most matches, most failed, slowest at p95 or at worst, or most recent. */
  order: z.enum([...aggregateOrders, "sum"]).default("count"),
  limit: z.number().int().min(1).max(500).default(100),
  /** Keys whose numbers are added up per group (`attr.cost_usd`), in `sums`; `order: "sum"` sorts by the first. */
  sum: z.array(z.string().min(1).max(200)).max(4).optional(),
});
export type AggregateQuery = z.input<typeof aggregateQuery>;

/**
 * Matches grouped by one key: how many, how many failed, how long (spans: average, p50, p95, slowest), when
 * first and last, and the latest one's trace (and, for logs, its text) to look at.
 */
export function compileAggregate(input: AggregateQuery, scope: string[] = []): Compiled {
  const q = aggregateQuery.parse(input);
  const params = new Params();
  const group = columnOf(q.signal, q.by, params);
  const where = compileWhere({ ...q, limit: 1 }, params, scope);
  const durations =
    q.signal === "traces"
      ? `avg(Duration) / 1e6 AS avgMs, quantile(0.5)(Duration) / 1e6 AS p50Ms, quantile(0.95)(Duration) / 1e6 AS p95Ms, max(Duration) / 1e6 AS maxMs, ''`
      : `NULL AS avgMs, NULL AS p50Ms, NULL AS p95Ms, NULL AS maxMs, argMax(substring(Body, 1, 300), Timestamp)`;
  if (q.order === "sum" && !q.sum?.length) throw new QueryError('order "sum" needs a key to add up (sum)');
  // Each sum key's numbers added up (what isn't a number counts as 0), as one map per group.
  const sums = q.sum?.length
    ? `,\n  map(${q.sum.map((key) => `${params.add(key)}, sum(toFloat64OrZero(toString(${columnOf(q.signal, key, params).sql})))`).join(", ")}) AS sums`
    : "";
  const order =
    q.order === "sum" ? `sums[${params.add(q.sum![0]!)}]` : { count: "count", errors: "errors", p95: "p95Ms", max: "maxMs", latest: "max(Timestamp)" }[q.order];
  return {
    sql: `SELECT toString(${group.sql}) AS value, count() AS count, countIf(${errorOf[q.signal]}) AS errors,
  ${durations} AS sample,
  ${iso("min(Timestamp)")} AS first, ${iso("max(Timestamp)")} AS latest, argMax(TraceId, Timestamp) AS latestTrace${sums}
FROM ${tableOf[q.signal]}
WHERE ${where}
GROUP BY value ORDER BY ${order} DESC, count DESC LIMIT ${q.limit}`,
    params: params.values,
  };
}

/** The keys whose top values a search offers as one-click filters. */
export const facetKeys: Record<Signal, readonly string[]> = {
  traces: ["host", "service", "name", "status", "kind"],
  logs: ["host", "service", "severity"],
};

/** The most common values of each facet key among the matches (filters on a key narrow its own list too). */
export function compileFacets(input: SeriesQuery, scope: string[] = [], top = 8): Compiled {
  const q = seriesQuery.parse(input);
  const params = new Params();
  const pairs = facetKeys[q.signal].map((key) => `(${params.add(key)}, toString(${columnOf(q.signal, key, params).sql}))`);
  const where = compileWhere({ ...q, limit: 1 }, params, scope);
  return {
    sql: `SELECT kv.1 AS key, kv.2 AS value, count() AS count
FROM ${tableOf[q.signal]} ARRAY JOIN [${pairs.join(", ")}] AS kv
WHERE ${where}
GROUP BY key, value ORDER BY count DESC LIMIT ${top} BY key`,
    params: params.values,
  };
}

/** Attribute prefixes that hold an app's state (`@hakeee/otel`'s `telemetryState`: its own, and its callers'). */
export const STATE_PREFIXES = ["app.", "client.app."] as const;

/**
 * The state the matches carried: every `app.*` and `client.app.*` attribute with its most common values, so
 * "vault unlocked" or "logged in" become one-click filters without anyone listing them. At most `keys` keys.
 */
export function compileStateFacets(input: SeriesQuery, scope: string[] = [], top = 8, keys = 12): Compiled {
  const q = seriesQuery.parse(input);
  const params = new Params();
  const where = compileWhere({ ...q, limit: 1 }, params, scope);
  const map = attributeMap[q.signal];
  const prefixes = STATE_PREFIXES.map((p) => `startsWith(x, ${params.add(p)})`).join(" OR ");
  return {
    sql: `SELECT k AS key, ${map}[k] AS value, count() AS count
FROM ${tableOf[q.signal]} ARRAY JOIN arrayFilter(x -> ${prefixes}, mapKeys(${map})) AS k
WHERE ${where}
GROUP BY key, value ORDER BY count DESC LIMIT ${top} BY key LIMIT ${top * keys}`,
    params: params.values,
  };
}

/** What a call went to when no span answered it: the peer the client span names, else "external". */
const PEER = `multiIf(
    SpanAttributes['peer.service'] != '', SpanAttributes['peer.service'],
    SpanAttributes['db.system.name'] != '', SpanAttributes['db.system.name'],
    SpanAttributes['db.system'] != '', SpanAttributes['db.system'],
    SpanAttributes['server.address'] != '', concat(SpanAttributes['server.address'], if(SpanAttributes['server.port'] != '', concat(':', SpanAttributes['server.port']), '')),
    'external')`;

/**
 * Who calls whom in a range: every client or producer span joined to the server or consumer span it started
 * (another service), or named by its peer when nothing answered with a span (a database, ClickHouse, an API).
 * At most a day: the join holds the range's server spans in memory.
 */
export function compileServiceMap(r: Range, scope: string[] = []): { edges: Compiled; nodes: Compiled } {
  if ("last" in r ? Number(r.last.slice(0, -1)) * UNIT_SECONDS[r.last.slice(-1)]! > 86_400 : rangeMs(r).toMs - rangeMs(r).fromMs > 86_400_000)
    throw new QueryError("the service map covers at most a day");
  const params = new Params();
  const and = scope.map((c) => ` AND ${c}`).join("");
  const edges = `SELECT c.service AS from, if(s.service != '', s.service, c.peer) AS to, s.service = '' AS external,
  count() AS calls, countIf(c.failed) AS errors, quantile(0.95)(c.Duration) / 1e6 AS p95Ms
FROM (
  SELECT TraceId, SpanId, ServiceName AS service, StatusCode = 'Error' AS failed, Duration, ${PEER} AS peer
  FROM otel_traces WHERE ${compileRange(r, params)} AND SpanKind IN ('Client', 'Producer')${and}
) AS c
LEFT JOIN (
  SELECT TraceId, ParentSpanId, ServiceName AS service FROM otel_traces
  WHERE ${compileRange(r, params)} AND SpanKind IN ('Server', 'Consumer') AND ParentSpanId != ''${and}
) AS s ON s.TraceId = c.TraceId AND s.ParentSpanId = c.SpanId
WHERE c.service != to
GROUP BY from, to, external ORDER BY calls DESC LIMIT 300`;
  const nodeParams = new Params();
  const nodes = `SELECT ServiceName AS name, count() AS requests, countIf(StatusCode = 'Error') AS errors, quantile(0.95)(Duration) / 1e6 AS p95Ms
FROM otel_traces WHERE ${compileRange(r, nodeParams)} AND (SpanKind IN ('Server', 'Consumer') OR ParentSpanId = '')${and}
GROUP BY name ORDER BY requests DESC LIMIT 200`;
  return { edges: { sql: edges, params: params.values }, nodes: { sql: nodes, params: nodeParams.values } };
}

/** Free words search this per signal. */
const textKey: Record<Signal, string> = { traces: "name", logs: "body" };
const DURATION_UNITS: Record<string, number> = { us: 0.001, ms: 1, s: 1000, m: 60_000 };

/** A duration as typed (`250`, `1.5s`, `2m`) to milliseconds, or undefined when it isn't one. */
export function parseDurationMs(text: string): number | undefined {
  const d = /^\d+(?:\.\d+)?(us|ms|s|m)?$/.exec(text.trim());
  return d ? Number(d[0].replace(/(us|ms|s|m)$/, "")) * DURATION_UNITS[d[1] ?? "ms"]! : undefined;
}

/** One filter token (`key=value`, `has:key`, a free word) as a condition. */
function tokenFilter(signal: Signal, token: string): Filter {
  const unquote = (v: string) => v.replace(/^"(.*)"$/s, "$1");
  const has = /^has:(.+)$/.exec(token);
  if (has) return { key: has[1]!, op: "exists" };
  const pair = /^([A-Za-z_][\w.-]*)(!=|!~|=|~|>|<)(.*)$/s.exec(token);
  if (pair) {
    const [, key, op, raw] = pair as unknown as [string, string, Filter["op"], string];
    let value: string | number = unquote(raw);
    if (key === "duration") {
      const ms = parseDurationMs(String(value));
      if (ms === undefined) throw new QueryError(`duration "${value}" isn't a number with an optional unit (us, ms, s, m)`);
      value = ms;
    }
    return { key, op, value };
  }
  const negated = token.startsWith("-") && token.length > 1;
  return { key: textKey[signal], op: negated ? "!~" : "~", value: unquote(negated ? token.slice(1) : token) };
}

/** Words and parentheses, quotes kept whole (a quoted value may hold spaces and parens). */
function tokenizeQuery(text: string): string[] {
  const toks: string[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "(" || c === ")") {
      toks.push(c);
      i++;
      continue;
    }
    let tok = "";
    while (i < text.length && !/\s/.test(text[i]!) && text[i] !== "(" && text[i] !== ")") {
      if (text[i] === '"') {
        const end = text.indexOf('"', i + 1);
        if (end === -1) throw new QueryError("unterminated quote in the query");
        tok += text.slice(i, end + 1);
        i = end + 1;
      } else {
        tok += text[i];
        i++;
      }
    }
    toks.push(tok);
  }
  return toks;
}

/**
 * A query typed as text, the way the search box, the filter builder, links and the CLI write it:
 *
 *   service=demo duration>250ms attr.http.route~rules has:attr.error.type "timed out" -healthcheck
 *   host=demo (status=Error OR status=Unset) duration>1s
 *
 * `key=value`, `!=`, `~` (contains), `!~`, `>` and `<`; `has:key` for an attribute being there;
 * values with spaces in double quotes. Other words search span names (traces) or log bodies
 * (logs), `-word` for those without it. Durations take `us`, `ms` (the default), `s` or `m`.
 * Adjacent conditions are `and`; `OR` (uppercase) joins alternatives, parentheses group —
 * `a b OR c` is `(a AND b) OR c`.
 */
export function parseQueryText(signal: Signal, text: string): Expr {
  const toks = tokenizeQuery(text);
  let pos = 0;
  const peek = () => toks[pos];

  function parseFactor(): Expr {
    const tok = peek();
    if (tok === "(") {
      pos++;
      const inner = parseOr();
      if (inner === undefined) throw new QueryError("empty () in the query");
      if (peek() !== ")") throw new QueryError("missing ) in the query");
      pos++;
      // A parenthesized group stays a group in the tree, even with one condition in it.
      return isGroup(inner) ? inner : { and: [inner] };
    }
    pos++;
    return tokenFilter(signal, tok!);
  }
  function parseAnd(): Expr | undefined {
    const items: Expr[] = [];
    while (pos < toks.length && peek() !== "OR" && peek() !== ")") items.push(parseFactor());
    if (items.length === 0) return undefined;
    return items.length === 1 ? items[0] : { and: items };
  }
  function parseOr(): Expr | undefined {
    const first = parseAnd();
    if (first === undefined) return undefined;
    const items = [first];
    while (peek() === "OR") {
      pos++;
      const next = parseAnd();
      if (next === undefined) throw new QueryError("OR needs a condition after it");
      items.push(next);
    }
    return items.length === 1 ? first : { or: items };
  }

  const parsedExpr = parseOr();
  if (pos < toks.length) throw new QueryError(`unexpected "${peek()}" in the query`);
  return parsedExpr === undefined ? { and: [] } : simplifyExpr(parsedExpr);
}

/** One condition back as text (`parseQueryText` reads it again). */
function formatFilter(f: Filter): string {
  const quote = (v: string) => (/[\s"]/.test(v) || v === "" ? `"${v.replaceAll('"', "")}"` : v);
  return f.op === "exists" ? `has:${f.key}` : `${f.key}${f.op}${quote(f.key === "duration" ? `${f.value}ms` : String(f.value ?? ""))}`;
}

/** An expression tree back as text: `and` as spaces, `or` as `OR`, nested groups in parentheses. */
export function formatQueryText(e: Expr): string {
  if (!isGroup(e)) return formatFilter(e);
  const child = (c: Expr) => (isGroup(c) ? `(${formatQueryText(c)})` : formatQueryText(c));
  return "and" in e ? e.and.map(child).join(" ") : e.or.map(child).join(" OR ");
}
