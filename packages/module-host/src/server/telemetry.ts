/**
 * OpenTelemetry for the host: a span per operation, event subscriber and job, and
 * operation and job metrics. Only `@opentelemetry/api` is used, so all of it is a
 * no-op until the app starts an SDK (`@hakeee/otel/register`); nothing here exports.
 *
 * What goes in is what the audit trail allows: names, ids, counts, durations and
 * error classes. Never an operation's input or result, an event's payload, or an
 * error's message unless the caller sees it anyway (an OperationError's).
 */
import { context, metrics, propagation, SpanKind, SpanStatusCode, trace, type Attributes, type Context, type Span } from "@opentelemetry/api";
import { OperationError } from "../contract.js";
import { ContractInputError } from "../standardSchema.js";

const SCOPE = "@hakeee/module-host";

const tracer = () => trace.getTracer(SCOPE);
const meter = () => metrics.getMeter(SCOPE);

let operationDuration: ReturnType<ReturnType<typeof meter>["createHistogram"]> | undefined;
let jobRuns: ReturnType<ReturnType<typeof meter>["createCounter"]> | undefined;
// Instruments are made on first use, so they come from the SDK the app started (if any).
const instruments = () => {
  operationDuration ??= meter().createHistogram("hakeee.operation.duration", {
    unit: "s",
    description: "Time an operation took, validation and authorization included",
    advice: { explicitBucketBoundaries: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] },
  });
  jobRuns ??= meter().createCounter("hakeee.job.runs", { description: "Job runs by outcome" });
  return { operationDuration, jobRuns };
};

/** Attribute names the platform adds; semantic-convention names are used where one fits. */
export const attr = {
  module: "hakeee.module",
  contract: "hakeee.contract",
  operation: "hakeee.operation",
  operationKind: "hakeee.operation.kind",
  outcome: "hakeee.outcome",
  status: "hakeee.status",
  org: "hakeee.org.id",
  event: "hakeee.event",
  job: "hakeee.job",
  jobId: "hakeee.job.id",
  jobAttempt: "hakeee.job.attempt",
  session: "hakeee.session",
  user: "user.id",
  errorType: "error.type",
} as const;

export interface TelemetryOptions {
  /**
   * Put the caller's user id on spans (`user.id`). Off by default: ids are small numbers,
   * so hashing them wouldn't hide anyone, and not every app wants them in telemetry.
   */
  userIds?: boolean;
  /** A span per SQLite statement run inside a traced request or job (default true). */
  queries?: boolean;
}

/** 2xx ok; 4xx is the caller's mistake (not a span error); anything else is ours. */
export function statusOf(error: unknown): number {
  if (error instanceof OperationError) return error.status;
  if (error instanceof ContractInputError) return 400;
  // Named, not imported: the class lives in the host's index, which imports this file.
  if (error instanceof Error && error.constructor.name === "ModuleVaultLockedError") return 423;
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : 500;
}

export function outcomeOf(status: number): string {
  return status < 300 ? "ok" : status === 403 ? "denied" : status === 400 ? "invalid" : status === 404 ? "not-found" : status === 423 ? "locked" : "error";
}

const errorTypeOf = (error: unknown) => (error instanceof Error ? error.constructor.name : typeof error);

/** A stack without its first line, which repeats the message (and could echo data). */
function stackOf(error: unknown): string | undefined {
  if (!(error instanceof Error) || !error.stack) return undefined;
  const lines = error.stack.split("\n");
  const frames = lines.slice(lines.findIndex((l) => /^\s+at /.test(l)));
  return frames.length > 0 && /^\s+at /.test(frames[0]!) ? `${errorTypeOf(error)}\n${frames.join("\n")}` : undefined;
}

/**
 * Marks a span failed. Expected refusals (4xx) only get their status; real failures get
 * `error.type`, the stack (frames only) and, for OperationErrors, their public message.
 */
export function recordFailure(span: Span, error: unknown): number {
  const status = statusOf(error);
  span.setAttribute(attr.status, status);
  span.setAttribute(attr.outcome, outcomeOf(status));
  if (status < 500) return status;
  const type = errorTypeOf(error);
  span.setAttribute(attr.errorType, type);
  const message = error instanceof OperationError ? error.message : type;
  span.setStatus({ code: SpanStatusCode.ERROR, message });
  // On the span itself rather than as a span event: span events are being deprecated in
  // favour of log records, and attributes keep the error queryable with the span.
  span.setAttribute("exception.type", type);
  span.setAttribute("exception.message", message);
  const stack = stackOf(error);
  if (stack) span.setAttribute("exception.stacktrace", stack);
  return status;
}

export interface OperationSpan {
  module: string;
  contract: string;
  operation: string;
  kind: "query" | "command";
  orgId?: number | undefined;
  userId?: number | undefined;
  session?: string | undefined;
}

/** Runs one operation inside its span and records its duration. */
export async function inOperation<T>(info: OperationSpan, options: TelemetryOptions, run: () => Promise<T>): Promise<T> {
  const attributes: Attributes = {
    [attr.module]: info.module,
    [attr.contract]: info.contract,
    [attr.operation]: info.operation,
    [attr.operationKind]: info.kind,
  };
  if (info.orgId !== undefined) attributes[attr.org] = info.orgId;
  if (info.session) attributes[attr.session] = info.session;
  if (options.userIds && info.userId !== undefined) attributes[attr.user] = String(info.userId);
  const started = performance.now();
  let status = 200;
  return tracer().startActiveSpan(`${info.contract}.${info.operation}`, { kind: SpanKind.INTERNAL, attributes }, async (span) => {
    try {
      const result = await run();
      span.setAttribute(attr.outcome, "ok");
      return result;
    } catch (error) {
      status = recordFailure(span, error);
      throw error;
    } finally {
      span.end();
      instruments().operationDuration.record((performance.now() - started) / 1000, {
        [attr.contract]: info.contract,
        [attr.operation]: info.operation,
        [attr.operationKind]: info.kind,
        [attr.outcome]: outcomeOf(status),
      });
    }
  });
}

/** One subscriber handling one event; a failure is recorded here and doesn't reach the emitter. */
export async function inSubscriber(
  info: { module: string; contract: string; event: string; orgId?: number | undefined },
  run: () => Promise<void>,
): Promise<void> {
  const attributes: Attributes = { [attr.module]: info.module, [attr.contract]: info.contract, [attr.event]: info.event };
  if (info.orgId !== undefined) attributes[attr.org] = info.orgId;
  return tracer().startActiveSpan(`${info.contract}.${info.event} → ${info.module}`, { kind: SpanKind.INTERNAL, attributes }, async (span) => {
    try {
      await run();
    } catch (error) {
      recordFailure(span, error);
      throw error;
    } finally {
      span.end();
    }
  });
}

/** The current trace as a `traceparent` value, to store with a job; undefined without an SDK. */
export function currentTraceParent(): string | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent;
}

/** The context a stored `traceparent` came from, so a job's run joins the trace that queued it. */
export function contextOf(traceParent: string | null | undefined): Context {
  if (!traceParent) return context.active();
  return propagation.extract(context.active(), { traceparent: traceParent });
}

export type JobOutcome = "done" | "retry" | "failed" | "deferred" | "waiting-for-vault";

/** One run of a job: a consumer span under the trace that queued it. */
export async function inJob(
  info: { module: string; name: string; id: number; attempt: number; orgId?: number | null | undefined; traceParent?: string | null | undefined },
  run: (span: Span) => Promise<JobOutcome>,
): Promise<void> {
  const attributes: Attributes = {
    [attr.module]: info.module,
    [attr.job]: info.name,
    [attr.jobId]: info.id,
    [attr.jobAttempt]: info.attempt,
  };
  if (info.orgId !== undefined && info.orgId !== null) attributes[attr.org] = info.orgId;
  const parent = contextOf(info.traceParent);
  const link = trace.getSpanContext(parent);
  await context.with(parent, () =>
    tracer().startActiveSpan(
      `job ${info.module}.${info.name}`,
      { kind: SpanKind.CONSUMER, attributes, ...(link ? { links: [{ context: link }] } : {}) },
      async (span) => {
        let outcome: JobOutcome | "error" = "error";
        try {
          outcome = await run(span);
          span.setAttribute(attr.outcome, outcome);
          if (outcome === "retry" || outcome === "failed") span.setStatus({ code: SpanStatusCode.ERROR, message: outcome });
        } catch (error) {
          recordFailure(span, error);
          throw error;
        } finally {
          span.end();
          instruments().jobRuns.add(1, { [attr.module]: info.module, [attr.job]: info.name, [attr.outcome]: outcome });
        }
      },
    ),
  );
}

// ── SQLite ────────────────────────────────────────────────────────────────────

/** `SELECT notes_note`: the operation and the first table, never values (db.query.summary). */
export function querySummary(sql: string): string {
  const text = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ").trim();
  const operation = (/^\s*(\w+)/.exec(text)?.[1] ?? "SQL").toUpperCase();
  const table = /\b(?:from|into|update|table(?:\s+if\s+(?:not\s+)?exists)?)\s+["`[]?([\w.]+)/i.exec(text)?.[1];
  return table ? `${operation} ${table}` : operation;
}

const STATEMENT_METHODS = ["run", "get", "all"] as const;
const TRACED_SQLITE = Symbol.for("@hakeee/module-host.traced-sqlite");

interface Prepares {
  prepare(sql: string): unknown;
}

/**
 * A span per statement run on this better-sqlite3 connection (`db.system.name` sqlite, the
 * summary as its name), for every module's drizzle queries alike. Only inside a span that
 * already exists, so the job runner's polling and the host's own bookkeeping outside any
 * request stay out of traces. Parameters are never recorded, and the SQL text only as its
 * summary: raw `exec` strings can hold literal values.
 */
export function traceSqlite(sqlite: Prepares): void {
  const target = sqlite as Prepares & { [TRACED_SQLITE]?: true };
  if (target[TRACED_SQLITE]) return;
  Object.defineProperty(target, TRACED_SQLITE, { value: true });
  const prepare = target.prepare.bind(target);
  target.prepare = (sql: string) => {
    const statement = prepare(sql) as Record<string, unknown>;
    const summary = querySummary(sql);
    for (const method of STATEMENT_METHODS) {
      const original = statement[method];
      if (typeof original !== "function") continue;
      statement[method] = function (this: unknown, ...args: unknown[]) {
        if (!trace.getActiveSpan()) return original.apply(this, args);
        const span = tracer().startSpan(summary, {
          kind: SpanKind.CLIENT,
          attributes: { "db.system.name": "sqlite", "db.query.summary": summary, "db.operation.name": summary.split(" ")[0]! },
        });
        try {
          return original.apply(this, args);
        } catch (error) {
          span.setAttribute(attr.errorType, errorTypeOf(error));
          span.setStatus({ code: SpanStatusCode.ERROR, message: errorTypeOf(error) });
          throw error;
        } finally {
          span.end();
        }
      };
    }
    return statement;
  };
}
