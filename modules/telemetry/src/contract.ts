import { defineContract } from "@hakeee/module-host";
import { z } from "zod";
import { aggregateOrders, aggregateQuery, query, range, seriesQuery, signals } from "./query.js";
export type { Expr } from "./query.js";

/** A range back from now as a page param (`15m`, `1h`, `7d`); a bad one is dropped. */
const lastParam = z
  .string()
  .regex(/^\d{1,5}[smhd]$/)
  .optional()
  .catch(undefined);

export const hostDto = z.object({
  /** `service.namespace` (devhost's name for a dev server), else the service name. */
  name: z.string(),
  services: z.array(z.string()),
  spans: z.number(),
  /** Spans that start work: server and consumer spans, and roots. */
  requests: z.number(),
  errors: z.number(),
  p95Ms: z.number().nullable(),
  logLines: z.number(),
  logErrors: z.number(),
  lastSeen: z.string(),
  /** Requests per bucket over the range, oldest first (`trendStepMs` apart). */
  trend: z.array(z.number()),
});
export type HostDto = z.infer<typeof hostDto>;

export const spanRow = z.object({
  /** UTC, ISO 8601 with microseconds. */
  time: z.string(),
  traceId: z.string(),
  spanId: z.string(),
  parentSpanId: z.string(),
  service: z.string(),
  name: z.string(),
  kind: z.string(),
  durationMs: z.number(),
  status: z.string(),
  host: z.string(),
});
export const logRow = z.object({
  time: z.string(),
  traceId: z.string(),
  spanId: z.string(),
  service: z.string(),
  severity: z.string(),
  body: z.string(),
  host: z.string(),
});

export const traceSpan = spanRow.extend({
  /** Milliseconds since the epoch, to the microsecond: where the span sits on the trace's timeline. */
  startMs: z.number(),
  statusMessage: z.string(),
  attributes: z.record(z.string(), z.string()),
  resource: z.record(z.string(), z.string()),
});
export type TraceSpan = z.infer<typeof traceSpan>;
export type LogRow = z.infer<typeof logRow>;

export const aggregateRow = z.object({
  value: z.string(),
  count: z.number(),
  errors: z.number(),
  /** Spans only: how long, in milliseconds. */
  avgMs: z.number().nullable(),
  p50Ms: z.number().nullable(),
  p95Ms: z.number().nullable(),
  maxMs: z.number().nullable(),
  /** UTC ISO. */
  first: z.string(),
  latest: z.string(),
  /** The latest match's trace (empty for a log line without one). */
  latestTrace: z.string(),
  /** Logs only: the latest line's text. */
  sample: z.string(),
});
export type AggregateRow = z.infer<typeof aggregateRow>;

export const telemetryContract = defineContract({
  id: "telemetry",
  version: 1,
  queries: {
    /** What sent telemetry in the range, grouped by host, with its health. */
    hosts: {
      input: z.object({ range: range.default({ last: "1h" }) }),
      output: z.object({ hosts: z.array(hostDto), trendStepMs: z.number() }),
      vault: false,
    },
    /** Spans or log lines matching a query, newest first, with the SQL that ran. */
    search: {
      input: query,
      output: z.object({ spans: z.array(spanRow), logs: z.array(logRow), sql: z.string() }),
      vault: false,
    },
    /** How many spans or log lines match per time bucket, and how many of them failed: the search's histogram. */
    series: {
      input: seriesQuery,
      output: z.object({ stepMs: z.number(), buckets: z.array(z.object({ start: z.number(), count: z.number(), errors: z.number() })) }),
      vault: false,
    },
    /** Matches grouped by a key (operations by `name`, routes by `attr.http.route`): counts, failures, timings, latest. */
    aggregate: {
      input: aggregateQuery,
      output: z.object({ rows: z.array(aggregateRow), sql: z.string() }),
      vault: false,
    },
    /** The most common values of a few keys among the matches, to filter by in one click. */
    facets: {
      input: seriesQuery,
      output: z.object({ facets: z.array(z.object({ key: z.string(), values: z.array(z.object({ value: z.string(), count: z.number() })) })) }),
      vault: false,
    },
    /** Who calls whom: services and what they call (other services, or a peer that sends no spans), with health. */
    serviceMap: {
      input: z.object({ range: range.default({ last: "1h" }) }),
      output: z.object({
        nodes: z.array(z.object({ name: z.string(), external: z.boolean(), requests: z.number(), errors: z.number(), p95Ms: z.number().nullable() })),
        edges: z.array(z.object({ from: z.string(), to: z.string(), calls: z.number(), errors: z.number(), p95Ms: z.number().nullable() })),
      }),
      vault: false,
    },
    /**
     * One trace: its spans in start order, the log lines that belong to it (with its trace id), and `nearby`: lines
     * the same hosts wrote while it ran that carry no trace id (a dev server's output, say), likely but not surely its.
     */
    trace: {
      input: z.object({ traceId: z.string().regex(/^[0-9a-f]{32}$/) }),
      output: z.object({ spans: z.array(traceSpan), logs: z.array(logRow), nearby: z.array(logRow) }),
      vault: false,
    },
  },
  pages: {
    /** What sent telemetry lately, and how it's doing. */
    hosts: { path: "/telemetry", params: z.object({ last: lastParam }) },
    /** Spans or log lines by a text query (`parseQueryText`), all in the address so it can be shared. */
    search: {
      path: "/telemetry/search",
      params: z.object({
        signal: z.enum(signals).catch("traces"),
        q: z.string().max(2000).optional(),
        last: lastParam,
        /** A window instead of `last` (a histogram column zoomed into); both UTC ISO. */
        from: z.iso.datetime({ offset: true }).optional().catch(undefined),
        to: z.iso.datetime({ offset: true }).optional().catch(undefined),
        /** Grouped instead of rows: matches grouped by this key (`name`, `attr.http.route`, …). */
        by: z.string().max(200).optional(),
        /** Biggest group first: most matches, most failed, slowest, or most recent. */
        order: z.enum(aggregateOrders).optional().catch(undefined),
      }),
    },
    /** Who calls whom, as a map. */
    map: { path: "/telemetry/map", params: z.object({ last: lastParam }) },
    /** One trace as a waterfall, a span's attributes, and the trace's log lines. */
    trace: { path: "/telemetry/traces/:traceId", params: z.object({ traceId: z.string().regex(/^[0-9a-f]{32}$/) }) },
  },
});
