import { defineContract } from "@hakeee/module-host";
import { z } from "zod";
import { query, range } from "./query.js";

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
});
export type HostDto = z.infer<typeof hostDto>;

export const spanRow = z.object({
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
  statusMessage: z.string(),
  attributes: z.record(z.string(), z.string()),
  resource: z.record(z.string(), z.string()),
});
export type TraceSpan = z.infer<typeof traceSpan>;
export type LogRow = z.infer<typeof logRow>;

export const telemetryContract = defineContract({
  id: "telemetry",
  version: 1,
  queries: {
    /** What sent telemetry in the range, grouped by host, with its health. */
    hosts: {
      input: z.object({ range: range.default({ last: "1h" }) }),
      output: z.object({ hosts: z.array(hostDto) }),
      vault: false,
    },
    /** Spans or log lines matching a query, newest first, with the SQL that ran. */
    search: {
      input: query,
      output: z.object({ spans: z.array(spanRow), logs: z.array(logRow), sql: z.string() }),
      vault: false,
    },
    /** One trace: its spans in start order and the log lines that belong to it. */
    trace: {
      input: z.object({ traceId: z.string().regex(/^[0-9a-f]{32}$/) }),
      output: z.object({ spans: z.array(traceSpan), logs: z.array(logRow) }),
      vault: false,
    },
  },
});
