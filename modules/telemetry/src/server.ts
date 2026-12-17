/**
 * The telemetry module reads what the OpenTelemetry Collector wrote to ClickHouse and answers
 * as the caller: hosts and their health, searches over spans and logs, and single traces.
 * It stores nothing of its own (yet), so it has no tables and nothing to export or erase.
 *
 *   createTelemetryServer({ clickhouse: { url, user: "lantern_ro", password } })
 *
 * One app, one store: rows aren't per org unless the Collector stamps an org on them;
 * then pass `orgAttribute` (a resource attribute holding `orgOf(call)`) and every query is
 * scoped to the caller's org.
 */
import { defineServerModule } from "@hakeee/module-host/server";
import { defaultOrgOf, type OrgOf } from "@hakeee/module-kit";
import { createClickHouse, type ClickHouse, type ClickHouseOptions } from "./clickhouse.js";
import { telemetryContract, type HostDto, type LogRow, type TraceSpan } from "./contract.js";
import { compileRange, compileSearch, Params, type Compiled } from "./query.js";

export interface TelemetryServerOptions {
  clickhouse: ClickHouseOptions | ClickHouse;
  /** A resource attribute holding the org id; unset: the store is the whole install's. */
  orgAttribute?: string;
  orgOf?: OrgOf;
}

const HOST = "if(ResourceAttributes['service.namespace'] != '', ResourceAttributes['service.namespace'], ServiceName)";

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

  return defineServerModule({
    contract: telemetryContract,
    implement: () => ({
      queries: {
        async hosts(call, { range }) {
          const scope = scopeOf(orgOf(call));
          const spansQ = new Params();
          const spanWhere = [compileRange(range, spansQ), ...(scope ? [scope.sql] : [])].join(" AND ");
          const logsQ = new Params();
          const logWhere = [compileRange(range, logsQ), ...(scope ? [scope.sql] : [])].join(" AND ");
          const [spans, logs] = await Promise.all([
            store.rows<Omit<HostDto, "logLines" | "logErrors">>(
              withScope(
                {
                  sql: `SELECT ${HOST} AS name, arraySort(groupUniqArray(ServiceName)) AS services, count() AS spans,
  countIf(SpanKind IN ('Server', 'Consumer') OR ParentSpanId = '') AS requests,
  countIf(StatusCode = 'Error') AS errors,
  quantileIf(0.95)(Duration, SpanKind IN ('Server', 'Consumer') OR ParentSpanId = '') / 1e6 AS p95Ms,
  toString(max(Timestamp)) AS lastSeen
FROM otel_traces WHERE ${spanWhere} GROUP BY name ORDER BY max(Timestamp) DESC LIMIT 200`,
                  params: spansQ.values,
                },
                scope,
              ),
            ),
            store.rows<{ name: string; logLines: number; logErrors: number; lastSeen: string }>(
              withScope(
                {
                  sql: `SELECT ${HOST} AS name, count() AS logLines, countIf(SeverityNumber >= 17) AS logErrors, toString(max(Timestamp)) AS lastSeen
FROM otel_logs WHERE ${logWhere} GROUP BY name LIMIT 200`,
                  params: logsQ.values,
                },
                scope,
              ),
            ),
          ]);
          const byName = new Map<string, HostDto>();
          for (const s of spans) byName.set(s.name, { ...s, p95Ms: Number.isFinite(s.p95Ms) ? s.p95Ms : null, logLines: 0, logErrors: 0 });
          for (const l of logs) {
            const host = byName.get(l.name);
            if (host) Object.assign(host, { logLines: l.logLines, logErrors: l.logErrors, lastSeen: host.lastSeen > l.lastSeen ? host.lastSeen : l.lastSeen });
            else byName.set(l.name, { services: [], spans: 0, requests: 0, errors: 0, p95Ms: null, ...l });
          }
          return { hosts: [...byName.values()].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)) };
        },

        async search(call, input) {
          const scope = scopeOf(orgOf(call));
          const compiled = withScope(compileSearch(input, scope ? [scope.sql] : []), scope);
          const rows = await store.rows<Record<string, unknown>>(compiled);
          return input.signal === "traces" ? { spans: rows as never, logs: [], sql: compiled.sql } : { spans: [], logs: rows as never, sql: compiled.sql };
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
                  sql: `SELECT toString(Timestamp) AS time, TraceId AS traceId, SpanId AS spanId, ParentSpanId AS parentSpanId,
  ServiceName AS service, SpanName AS name, SpanKind AS kind, Duration / 1e6 AS durationMs, StatusCode AS status,
  StatusMessage AS statusMessage, ResourceAttributes['devhost.name'] AS host,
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
                  sql: `SELECT toString(Timestamp) AS time, TraceId AS traceId, SpanId AS spanId, ServiceName AS service,
  SeverityText AS severity, substring(Body, 1, 2000) AS body, ResourceAttributes['devhost.name'] AS host
FROM otel_logs WHERE TraceId = {trace:String} AND ${window}${scoped}
ORDER BY Timestamp LIMIT 1000`,
                  params: { trace: traceId },
                },
                scope,
              ),
            ),
          ]);
          return { spans, logs };
        },
      },
    }),
    setup(ctx) {
      ctx.privacy.none("reads telemetry from ClickHouse and stores nothing; personal data isn't recorded in spans (module-host DESIGN.md Telemetry)");
    },
  });
}
