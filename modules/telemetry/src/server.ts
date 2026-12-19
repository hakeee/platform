/**
 * The telemetry module reads what the OpenTelemetry Collector wrote to ClickHouse and answers
 * as the caller: hosts and their health, searches over spans and logs, and single traces.
 * What it keeps is its own: saved searches, per org, some with an alert it checks every minute,
 * emitting `alerted` when one starts or stops firing (the app tells people).
 *
 *   createTelemetryServer({ clickhouse: { url, user: "lantern_ro", password } })
 *
 * One app, one store: rows aren't per org unless the Collector stamps an org on them;
 * then pass `orgAttribute` (a resource attribute holding `orgOf(call)`) and every query is
 * scoped to the caller's org.
 */
import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { defaultOrgOf, type OrgOf } from "@hakeee/module-kit";
import { and, eq, isNotNull } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { createClickHouse, type ClickHouse, type ClickHouseOptions } from "./clickhouse.js";
import * as schema from "./schema.js";
import { telemetrySaved } from "./schema.js";
import { telemetryContract, type HostDto, type LogRow, type SavedDto, type TraceSpan } from "./contract.js";
import {
  bucketStarts,
  compileAggregate,
  compileMeasure,
  parseQueryText,
  QueryError,
  type AlertMeasure,
  compileFacets,
  compileStateFacets,
  facetKeys,
  compileRange,
  compileSearch,
  compileSeries,
  compileServiceMap,
  HOST,
  iso,
  Params,
  rangeMs,
  stepFor,
  type Compiled,
} from "./query.js";

export interface TelemetryServerOptions {
  clickhouse: ClickHouseOptions | ClickHouse;
  /** A resource attribute holding the org id; unset: the store is the whole install's. */
  orgAttribute?: string;
  orgOf?: OrgOf;
  /** How often alerts are checked, in milliseconds; default a minute, 0 for never (tests call `checkAlerts`). */
  checkMs?: number;
  now?: () => number;
}

/** Spans that start work: server and consumer spans, and roots. */
const REQUEST = "(SpanKind IN ('Server', 'Consumer') OR ParentSpanId = '')";
const TREND_BUCKETS = 30;
const NEARBY_MS = 1000;
/** An `Array(String)` query parameter: ClickHouse reads it as a literal, so quotes and backslashes are escaped. */
const arrayParam = (values: readonly string[]) => `[${values.map((v) => `'${v.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`).join(",")}]`;
const NEARBY_LIMIT = 200;

export function createTelemetryServer(options: TelemetryServerOptions) {
  const orgOf = options.orgOf ?? defaultOrgOf;
  const store: ClickHouse = "rows" in options.clickhouse ? options.clickhouse : createClickHouse(options.clickhouse);

  /** The caller's org as a condition, with its own parameters (`scope_*`, never clashing with `p<n>`). */
  const scopeOf = (orgId: number): Compiled | undefined =>
    options.orgAttribute
      ? { sql: "ResourceAttributes[{scope_key:String}] = {scope_org:String}", params: { scope_key: options.orgAttribute, scope_org: String(orgId) } }
      : undefined;
  const withScope = (compiled: Compiled, scope: Compiled | undefined): Compiled =>
    scope ? { sql: compiled.sql, params: { ...compiled.params, ...scope.params } } : compiled;

  /**
   * Log lines without a trace id that the trace's hosts wrote while it ran (a second either side): a dev server's
   * output through devhost, a library that logs on its own. Likely the trace's, not surely: other requests run too.
   */
  async function nearbyLogs(spans: readonly TraceSpan[], scope: Compiled | undefined): Promise<LogRow[]> {
    if (spans.length === 0) return [];
    const from = Math.min(...spans.map((s) => s.startMs)) - NEARBY_MS;
    const to = Math.max(...spans.map((s) => s.startMs + s.durationMs)) + NEARBY_MS;
    return store.rows<LogRow>(
      withScope(
        {
          sql: `SELECT ${iso("Timestamp")} AS time, TraceId AS traceId, SpanId AS spanId, ServiceName AS service,
  SeverityText AS severity, substring(Body, 1, 2000) AS body, ${HOST} AS host
FROM otel_logs
WHERE Timestamp >= fromUnixTimestamp64Milli({from:Int64}) AND Timestamp <= fromUnixTimestamp64Milli({to:Int64})
  AND TraceId = '' AND has({hosts:Array(String)}, ${HOST})${scope ? ` AND ${scope.sql}` : ""}
ORDER BY Timestamp LIMIT ${NEARBY_LIMIT}`,
          params: { from: Math.floor(from), to: Math.ceil(to), hosts: arrayParam([...new Set(spans.map((s) => s.host))]) },
        },
        scope,
      ),
    );
  }

  const now = options.now ?? Date.now;
  const isoOf = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

  return defineServerModule({
    contract: telemetryContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      type Row = typeof telemetrySaved.$inferSelect;
      const toDto = (r: Row): SavedDto => ({
        id: r.id,
        name: r.name,
        signal: r.signal,
        query: r.query,
        by: r.by,
        alert:
          r.alertMeasure && r.alertAbove !== null && r.alertWindow
            ? { measure: r.alertMeasure, above: r.alertAbove, window: r.alertWindow as NonNullable<SavedDto["alert"]>["window"] }
            : null,
        state: r.state,
        lastValue: r.lastValue,
        checkedAt: isoOf(r.checkedAt),
        firedAt: isoOf(r.firedAt),
      });

      /** An alert's measure now: its query over its window, as its org. */
      async function measure(r: Row): Promise<number> {
        const scope = scopeOf(r.orgId);
        const compiled = withScope(compileMeasure(r.signal, parseQueryText(r.signal, r.query), { last: r.alertWindow! }, scope ? [scope.sql] : []), scope);
        const [row] = await store.rows<{ count: number; errors: number; p95Ms: number }>(compiled);
        const value = row ? Number(row[(r.alertMeasure === "p95" ? "p95Ms" : r.alertMeasure!) as "count" | "errors" | "p95Ms"]) : 0;
        return Number.isFinite(value) ? value : 0;
      }

      let checking: Promise<{ checked: number; changed: number }> | undefined;
      /** Every alert, measured; the ones that crossed their threshold either way change state and emit `alerted`. */
      async function check(): Promise<{ checked: number; changed: number }> {
        const rows = db.select().from(telemetrySaved).where(isNotNull(telemetrySaved.alertMeasure)).all();
        let checked = 0;
        let changed = 0;
        for (const r of rows) {
          let value: number;
          try {
            value = await measure(r);
          } catch {
            continue; // ClickHouse away, or a query that no longer parses: the state stays, tried again next time
          }
          checked++;
          const time = now();
          const state = value > r.alertAbove! ? "firing" : "ok";
          db.update(telemetrySaved)
            .set({ lastValue: value, checkedAt: time, state, ...(state === "firing" && r.state !== "firing" ? { firedAt: time } : {}) })
            .where(eq(telemetrySaved.id, r.id))
            .run();
          if (state === r.state) continue;
          changed++;
          const system: Caller = { userId: 0, sessionId: "telemetry-alerts", orgId: r.orgId };
          await ctx
            .emit(system, "alerted", {
              orgId: r.orgId,
              id: r.id,
              name: r.name,
              signal: r.signal,
              query: r.query,
              measure: r.alertMeasure! as AlertMeasure,
              above: r.alertAbove!,
              window: r.alertWindow! as NonNullable<SavedDto["alert"]>["window"],
              value,
              state: state === "firing" ? "firing" : "resolved",
              at: new Date(time).toISOString(),
            })
            .catch(() => undefined);
        }
        return { checked, changed };
      }
      const checkOnce = () => (checking ??= check().finally(() => (checking = undefined)));

      const checkMs = options.checkMs ?? 60_000;
      if (checkMs > 0) {
        ctx.routes((app) => {
          const timer = setInterval(() => void checkOnce().catch((error: unknown) => app.log.error({ err: error }, "telemetry: alert check failed")), checkMs);
          timer.unref();
          app.addHook("onClose", async () => clearInterval(timer));
        });
      }

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select({ id: telemetrySaved.id }).from(telemetrySaved).where(eq(telemetrySaved.createdBy, userId)).all().length;
          return n ? { savedSearchesCreated: n } : undefined;
        },
        erase: (_call, userId) => ({
          anonymized: db.update(telemetrySaved).set({ createdBy: null }).where(eq(telemetrySaved.createdBy, userId)).run().changes,
        }),
      });

      return {
        queries: {
          async hosts(call, { range }) {
            const scope = scopeOf(orgOf(call));
            const spansQ = new Params();
            const spanWhere = [compileRange(range, spansQ), ...(scope ? [scope.sql] : [])].join(" AND ");
            const logsQ = new Params();
            const logWhere = [compileRange(range, logsQ), ...(scope ? [scope.sql] : [])].join(" AND ");
            const { fromMs, toMs } = rangeMs(range);
            const trendStepMs = stepFor(toMs - fromMs, TREND_BUCKETS);
            const starts = bucketStarts(fromMs, toMs, trendStepMs);
            const trendQ = new Params();
            const trendWhere = [compileRange(range, trendQ), REQUEST, ...(scope ? [scope.sql] : [])].join(" AND ");
            const step = trendQ.add(trendStepMs, "UInt64");
            const [spans, logs, trend] = await Promise.all([
              store.rows<Omit<HostDto, "logLines" | "logErrors">>(
                withScope(
                  {
                    sql: `SELECT ${HOST} AS name, arraySort(groupUniqArray(ServiceName)) AS services, count() AS spans,
  countIf(${REQUEST}) AS requests,
  countIf(StatusCode = 'Error') AS errors,
  quantileIf(0.95)(Duration, ${REQUEST}) / 1e6 AS p95Ms,
  ${iso("max(Timestamp)")} AS lastSeen
FROM otel_traces WHERE ${spanWhere} GROUP BY name ORDER BY max(Timestamp) DESC LIMIT 200`,
                    params: spansQ.values,
                  },
                  scope,
                ),
              ),
              store.rows<{ name: string; logLines: number; logErrors: number; lastSeen: string }>(
                withScope(
                  {
                    sql: `SELECT ${HOST} AS name, count() AS logLines, countIf(SeverityNumber >= 17) AS logErrors, ${iso("max(Timestamp)")} AS lastSeen
FROM otel_logs WHERE ${logWhere} GROUP BY name LIMIT 200`,
                    params: logsQ.values,
                  },
                  scope,
                ),
              ),
              store.rows<{ name: string; start: number; n: number }>(
                withScope(
                  {
                    sql: `SELECT ${HOST} AS name, intDiv(toUnixTimestamp64Milli(Timestamp), ${step}) * ${step} AS start, count() AS n
FROM otel_traces WHERE ${trendWhere} GROUP BY name, start`,
                    params: trendQ.values,
                  },
                  scope,
                ),
              ),
            ]);
            const index = new Map(starts.map((start, i) => [start, i]));
            const trendOf = (name: string) => {
              const counts = starts.map(() => 0);
              for (const row of trend) {
                const i = index.get(Number(row.start));
                if (row.name === name && i !== undefined) counts[i] = (counts[i] ?? 0) + row.n;
              }
              return counts;
            };
            const byName = new Map<string, HostDto>();
            for (const s of spans)
              byName.set(s.name, { ...s, p95Ms: Number.isFinite(s.p95Ms) ? s.p95Ms : null, logLines: 0, logErrors: 0, trend: trendOf(s.name) });
            for (const l of logs) {
              const host = byName.get(l.name);
              if (host)
                Object.assign(host, { logLines: l.logLines, logErrors: l.logErrors, lastSeen: host.lastSeen > l.lastSeen ? host.lastSeen : l.lastSeen });
              else byName.set(l.name, { services: [], spans: 0, requests: 0, errors: 0, p95Ms: null, ...l, trend: starts.map(() => 0) });
            }
            return { hosts: [...byName.values()].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)), trendStepMs };
          },

          async search(call, input) {
            const scope = scopeOf(orgOf(call));
            const compiled = withScope(compileSearch(input, scope ? [scope.sql] : []), scope);
            const rows = await store.rows<Record<string, unknown>>(compiled);
            return input.signal === "traces" ? { spans: rows as never, logs: [], sql: compiled.sql } : { spans: [], logs: rows as never, sql: compiled.sql };
          },

          async series(call, input) {
            const scope = scopeOf(orgOf(call));
            const { stepMs, starts, ...compiled } = compileSeries(input, scope ? [scope.sql] : []);
            const rows = await store.rows<{ start: number; count: number; errors: number }>(withScope(compiled, scope));
            const byStart = new Map(rows.map((r) => [Number(r.start), r]));
            return { stepMs, buckets: starts.map((start) => ({ start, count: byStart.get(start)?.count ?? 0, errors: byStart.get(start)?.errors ?? 0 })) };
          },

          async aggregate(call, input) {
            const scope = scopeOf(orgOf(call));
            const compiled = withScope(compileAggregate(input, scope ? [scope.sql] : []), scope);
            const rows = await store.rows<Record<string, unknown>>(compiled);
            const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
            return {
              rows: rows.map((r) => ({
                value: String(r.value),
                count: Number(r.count),
                errors: Number(r.errors),
                avgMs: num(r.avgMs),
                p50Ms: num(r.p50Ms),
                p95Ms: num(r.p95Ms),
                maxMs: num(r.maxMs),
                first: String(r.first),
                latest: String(r.latest),
                latestTrace: String(r.latestTrace ?? ""),
                sample: String(r.sample ?? ""),
                ...(r.sums ? { sums: Object.fromEntries(Object.entries(r.sums as Record<string, unknown>).map(([k, v]) => [k, Number(v)])) } : {}),
              })),
              sql: compiled.sql,
            };
          },

          async facets(call, input) {
            const scope = scopeOf(orgOf(call));
            type Row = { key: string; value: string; count: number };
            const [rows, state] = await Promise.all([
              store.rows<Row>(withScope(compileFacets(input, scope ? [scope.sql] : []), scope)),
              store.rows<Row>(withScope(compileStateFacets(input, scope ? [scope.sql] : []), scope)),
            ]);
            const valuesOf = (from: readonly Row[], key: string) =>
              from.filter((r) => r.key === key && r.value !== "").map(({ value, count }) => ({ value, count }));
            // The app's state (`attr.app.*`, `attr.client.app.*`) after the fixed keys, in key order.
            const stateKeys = [...new Set(state.map((r) => r.key))].sort();
            return {
              facets: [
                ...facetKeys[input.signal].map((key) => ({ key, values: valuesOf(rows, key) })),
                ...stateKeys.map((key) => ({ key: `attr.${key}`, values: valuesOf(state, key) })),
              ],
            };
          },

          async serviceMap(call, { range }) {
            const scope = scopeOf(orgOf(call));
            const map = compileServiceMap(range, scope ? [scope.sql] : []);
            const finite = (n: number) => (Number.isFinite(n) ? n : null);
            const [edges, nodes] = await Promise.all([
              store.rows<{ from: string; to: string; external: number; calls: number; errors: number; p95Ms: number }>(withScope(map.edges, scope)),
              store.rows<{ name: string; requests: number; errors: number; p95Ms: number }>(withScope(map.nodes, scope)),
            ]);
            const byName = new Map(nodes.map((n) => [n.name, { ...n, external: false, p95Ms: finite(n.p95Ms) }]));
            for (const e of edges)
              for (const [name, external] of [
                [e.from, false],
                [e.to, !!e.external],
              ] as const)
                if (!byName.has(name)) byName.set(name, { name, external, requests: 0, errors: 0, p95Ms: null });
            return {
              nodes: [...byName.values()],
              edges: edges.map((e) => ({ from: e.from, to: e.to, calls: e.calls, errors: e.errors, p95Ms: finite(e.p95Ms) })),
            };
          },

          async trace(call, { traceId }) {
            const scope = scopeOf(orgOf(call));
            const scoped = scope ? ` AND ${scope.sql}` : "";
            // The exporter keeps each trace's first and last time, so the big table is read in that window only.
            const window = `Timestamp >= (SELECT min(Start) FROM otel_traces_trace_id_ts WHERE TraceId = {trace:String}) - INTERVAL 1 MINUTE
  AND Timestamp <= (SELECT max(End) FROM otel_traces_trace_id_ts WHERE TraceId = {trace:String}) + INTERVAL 1 MINUTE`;
            const [spans, logs] = await Promise.all([
              store.rows<TraceSpan>(
                withScope(
                  {
                    sql: `SELECT ${iso("Timestamp")} AS time, toUnixTimestamp64Micro(Timestamp) / 1000 AS startMs, TraceId AS traceId, SpanId AS spanId, ParentSpanId AS parentSpanId,
  ServiceName AS service, SpanName AS name, SpanKind AS kind, Duration / 1e6 AS durationMs, StatusCode AS status,
  StatusMessage AS statusMessage, ${HOST} AS host,
  SpanAttributes AS attributes, ResourceAttributes AS resource
FROM otel_traces WHERE TraceId = {trace:String} AND ${window}${scoped}
ORDER BY Timestamp LIMIT 5000`,
                    params: { trace: traceId },
                  },
                  scope,
                ),
              ),
              store.rows<LogRow>(
                withScope(
                  {
                    sql: `SELECT ${iso("Timestamp")} AS time, TraceId AS traceId, SpanId AS spanId, ServiceName AS service,
  SeverityText AS severity, substring(Body, 1, 2000) AS body, ${HOST} AS host
FROM otel_logs WHERE TraceId = {trace:String} AND ${window}${scoped}
ORDER BY Timestamp LIMIT 1000`,
                    params: { trace: traceId },
                  },
                  scope,
                ),
              ),
            ]);
            return { spans, logs, nearby: await nearbyLogs(spans, scope) };
          },

          saved(call) {
            const rows = db
              .select()
              .from(telemetrySaved)
              .where(eq(telemetrySaved.orgId, orgOf(call)))
              .all();
            return { saved: rows.sort((a, b) => a.name.localeCompare(b.name)).map(toDto) };
          },
        },
        commands: {
          save(call, input) {
            try {
              parseQueryText(input.signal, input.query);
            } catch (error) {
              if (error instanceof QueryError) throw new OperationError(400, error.message);
              throw error;
            }
            if (input.alert?.measure === "p95" && input.signal !== "traces") throw new OperationError(400, "p95 is a span measure");
            const orgId = orgOf(call);
            const time = now();
            const fields = {
              name: input.name,
              signal: input.signal,
              query: input.query.trim(),
              by: input.by ?? null,
              alertMeasure: input.alert?.measure ?? null,
              alertAbove: input.alert?.above ?? null,
              alertWindow: input.alert?.window ?? null,
              updatedAt: time,
            };
            if (input.id !== undefined) {
              const found = db
                .select()
                .from(telemetrySaved)
                .where(and(eq(telemetrySaved.id, input.id), eq(telemetrySaved.orgId, orgId)))
                .get();
              if (!found) throw new OperationError(404, "no such saved search");
              // A changed alert starts over: its old state was about another question.
              const same =
                found.alertMeasure === fields.alertMeasure &&
                found.alertAbove === fields.alertAbove &&
                found.alertWindow === fields.alertWindow &&
                found.query === fields.query &&
                found.signal === fields.signal;
              db.update(telemetrySaved)
                .set({ ...fields, ...(same ? {} : { state: "ok", lastValue: null, checkedAt: null, firedAt: null }) })
                .where(eq(telemetrySaved.id, found.id))
                .run();
              return { id: found.id };
            }
            const row = db
              .insert(telemetrySaved)
              .values({ ...fields, orgId, createdBy: call.userId || null, createdAt: time })
              .returning({ id: telemetrySaved.id })
              .get();
            return { id: row.id };
          },
          remove(call, { id }) {
            const gone = db
              .delete(telemetrySaved)
              .where(and(eq(telemetrySaved.id, id), eq(telemetrySaved.orgId, orgOf(call))))
              .run().changes;
            if (!gone) throw new OperationError(404, "no such saved search");
            return {};
          },
          checkAlerts: () => checkOnce(),
        },
      };
    },
  });
}
