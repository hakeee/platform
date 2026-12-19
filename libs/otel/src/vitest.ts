/**
 * Test runs as traces, so "what broke, since which commit, how often" is a query in the telemetry viewer instead of
 * a scroll through terminal output. A vitest reporter:
 *
 *   // vitest config: only when an OTLP endpoint is set, so CI and everyone else keep vitest's own reporters
 *   reporters: process.env.OTEL_EXPORTER_OTLP_ENDPOINT ? ["default", "<path to>/@hakeee/otel/src/vitest.ts"] : undefined
 *
 * Each run is one trace: a `vitest <package>` span with the counts, a `test file <path>` span per file, and a
 * `test <full name>` span for every test that failed, was slow (`slowMs`, default 1 s) or passed only on a retry,
 * the failures with an `exception` event each (type, message, stack, the expected/actual diff) and `test.expected`,
 * `test.actual`, `code.file.path` and `code.line.number` on the span itself for viewers that don't show events. Failed ones are
 * spans with status Error, so they show wherever failures do.
 *
 * Resource: `service.name` vitest, `service.namespace` `<repo>-tests` (the host, beside the repo's dev servers),
 * `vcs.repository.name`, `vcs.ref.head.name` and `.revision`, `deployment.environment.name` test. The run span says
 * how many files differ from that revision (`vcs.uncommitted_files`), so a failure on uncommitted work is told
 * apart from one on a commit.
 *
 * Sent as OTLP/JSON to OTEL_EXPORTER_OTLP_TRACES_ENDPOINT or `<OTEL_EXPORTER_OTLP_ENDPOINT>/v1/traces` (headers from
 * OTEL_EXPORTER_OTLP_HEADERS) when the run ends, within 3 s; a Collector that's down never fails the tests.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Reporter, SerializedError, TestCase, TestModule, TestRunEndReason, TestSpecification, Vitest } from "vitest/node";

export interface OtelReporterOptions {
  /** Tests at least this slow (ms) get a span even when they pass (default 1000). */
  slowMs?: number;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /** Where git and package.json are read (default the vitest root). */
  cwd?: string;
}

type Value = { stringValue: string } | { intValue: string } | { boolValue: boolean } | { doubleValue: number };
type Attribute = { key: string; value: Value };
interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: 1;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: Attribute[];
  status: { code: 0 | 1 | 2; message?: string };
  events?: { timeUnixNano: string; name: string; attributes: Attribute[] }[];
}

const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const nanos = (ms: number) => `${BigInt(Math.round(ms * 1000)) * 1000n}`;
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function attributes(values: Record<string, string | number | boolean | undefined>): Attribute[] {
  const out: Attribute[] = [];
  for (const [key, v] of Object.entries(values)) {
    if (v === undefined || v === "") continue;
    if (typeof v === "boolean") out.push({ key, value: { boolValue: v } });
    else if (typeof v === "number") out.push({ key, value: Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } });
    else out.push({ key, value: { stringValue: cut(v, 4096) } });
  }
  return out;
}

/** OTEL_EXPORTER_OTLP_HEADERS: `a=1,b=x%2Cy`. */
function headersOf(text: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const pair of (text ?? "").split(",")) {
    const at = pair.indexOf("=");
    if (at > 0) headers[pair.slice(0, at).trim()] = decodeURIComponent(pair.slice(at + 1).trim());
  }
  return headers;
}

/** Where traces go, or undefined when telemetry is off. */
export function tracesEndpoint(env: Record<string, string | undefined>): string | undefined {
  if (env.OTEL_SDK_DISABLED === "true" || env.OTEL_TRACES_EXPORTER === "none") return undefined;
  if (env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) return env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  if (env.OTEL_EXPORTER_OTLP_ENDPOINT) return `${env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/, "")}/v1/traces`;
  return undefined;
}

const git = (cwd: string, ...args: string[]) => {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trim();
  } catch {
    return "";
  }
};

/** The repo, branch, revision and uncommitted files of a folder; empty strings outside git. */
export function checkoutOf(cwd: string) {
  const common = git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const repo = common ? (basename(common) === ".git" ? basename(dirname(common)) : basename(common, ".git")) : basename(cwd);
  const status = common ? git(cwd, "status", "--porcelain") : "";
  return {
    repo,
    branch: common ? git(cwd, "branch", "--show-current") : "",
    revision: common ? git(cwd, "rev-parse", "--short=12", "HEAD") : "",
    uncommitted: status ? status.split("\n").length : 0,
  };
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function packageName(cwd: string): string {
  try {
    return (JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { name?: string }).name ?? basename(cwd);
  } catch {
    return basename(cwd);
  }
}

/** A serialized value on one line, short. */
const flat = (value: unknown) => (typeof value === "string" && value ? cut(value.replace(/\s+/g, " ").trim(), 300) : undefined);

/** Where a failure points in the test file itself: the first stack frame in it. */
function lineIn(file: string, errors: readonly SerializedError[]): number | undefined {
  for (const error of errors) for (const frame of error.stacks ?? []) if (frame.file === file) return frame.line;
  return undefined;
}

function exceptionEvent(error: SerializedError, atMs: number) {
  const diff = typeof error.diff === "string" ? error.diff : undefined;
  return {
    timeUnixNano: nanos(atMs),
    name: "exception",
    attributes: attributes({
      "exception.type": error.name ?? "Error",
      "exception.message": cut(error.message ?? "", 2000),
      "exception.stacktrace": error.stack ? cut(error.stack, 8000) : undefined,
      // vitest's own: what was expected against what came, as its terminal diff (colours off).
      "test.error.diff": diff ? cut(diff.replace(/\x1b\[[0-9;]*m/g, ""), 4000) : undefined,
    }),
  };
}

export default class OtelReporter implements Reporter {
  private readonly slowMs: number;
  private readonly env: Record<string, string | undefined>;
  private readonly doFetch: typeof fetch;
  private cwd: string;
  private runStart = 0;
  private readonly moduleStart = new Map<string, number>();

  constructor(options: OtelReporterOptions = {}) {
    this.slowMs = options.slowMs ?? 1000;
    this.env = options.env ?? process.env;
    this.doFetch = options.fetch ?? fetch;
    this.cwd = options.cwd ?? process.cwd();
  }

  onInit(vitest: Vitest) {
    this.cwd = vitest.config.root ?? this.cwd;
  }

  onTestRunStart(_specifications: ReadonlyArray<TestSpecification>) {
    this.runStart = Date.now();
    this.moduleStart.clear();
  }

  onTestModuleStart(module: TestModule) {
    this.moduleStart.set(module.moduleId, Date.now());
  }

  async onTestRunEnd(modules: ReadonlyArray<TestModule>, unhandled: ReadonlyArray<SerializedError>, reason: TestRunEndReason) {
    const endpoint = tracesEndpoint(this.env);
    if (!endpoint) return;
    const body = this.trace(modules, unhandled, reason, Date.now());
    try {
      const response = await this.doFetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...headersOf(this.env.OTEL_EXPORTER_OTLP_HEADERS),
          ...headersOf(this.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) process.stderr.write(`@hakeee/otel/vitest: ${endpoint} answered ${response.status}; this run isn't in the viewer\n`);
    } catch (error) {
      process.stderr.write(`@hakeee/otel/vitest: couldn't send this run to ${endpoint} (${error instanceof Error ? error.message : String(error)})\n`);
    }
  }

  /** The run as one OTLP/JSON request. */
  trace(modules: ReadonlyArray<TestModule>, unhandled: ReadonlyArray<SerializedError>, reason: TestRunEndReason, endMs: number) {
    const checkout = checkoutOf(this.cwd);
    const pkg = packageName(this.cwd);
    const traceId = hex(16);
    const runId = hex(8);
    const spans: OtlpSpan[] = [];
    const totals = { passed: 0, failed: 0, skipped: 0, files: modules.length, failedFiles: 0 };
    const runStart = this.runStart || endMs;

    for (const module of modules) {
      const moduleId = hex(8);
      const counts = { passed: 0, failed: 0, skipped: 0 };
      const file = module.relativeModuleId;
      let lastEnd = this.moduleStart.get(module.moduleId) ?? runStart;
      for (const test of module.children.allTests()) {
        const result = test.result();
        if (result.state === "passed") counts.passed++;
        else if (result.state === "failed") counts.failed++;
        else if (result.state === "skipped") counts.skipped++;
        const diag = test.diagnostic();
        if (diag) lastEnd = Math.max(lastEnd, diag.startTime + diag.duration);
        const failed = result.state === "failed";
        if (!diag || !(failed || diag.flaky || diag.duration >= this.slowMs)) continue;
        spans.push(this.testSpan(test, traceId, moduleId, file));
      }
      const collectErrors = module.errors();
      const failed = counts.failed > 0 || collectErrors.length > 0 || module.state() === "failed";
      if (failed) totals.failedFiles++;
      totals.passed += counts.passed;
      totals.failed += counts.failed;
      totals.skipped += counts.skipped;
      const start = this.moduleStart.get(module.moduleId) ?? runStart;
      const end = Math.max(lastEnd, start + module.diagnostic().duration);
      spans.push({
        traceId,
        spanId: moduleId,
        parentSpanId: runId,
        name: `test file ${file}`,
        kind: 1,
        startTimeUnixNano: nanos(start),
        endTimeUnixNano: nanos(end),
        attributes: attributes({
          "code.file.path": file,
          "test.suite.name": file,
          "test.suite.run.status": failed ? "failure" : "success",
          "test.passed": counts.passed,
          "test.failed": counts.failed,
          "test.skipped": counts.skipped,
          "test.collect_ms": module.diagnostic().collectDuration,
        }),
        status: failed
          ? { code: 2, message: cut(collectErrors[0]?.message ?? `${counts.failed} test${counts.failed === 1 ? "" : "s"} failed`, 500) }
          : { code: 0 },
        ...(collectErrors.length ? { events: collectErrors.map((e) => exceptionEvent(e, start)) } : {}),
      });
    }

    for (const error of unhandled)
      spans.push({
        traceId,
        spanId: hex(8),
        parentSpanId: runId,
        name: "unhandled error",
        kind: 1,
        startTimeUnixNano: nanos(endMs),
        endTimeUnixNano: nanos(endMs),
        attributes: [],
        status: { code: 2, message: cut(error.message ?? "", 500) },
        events: [exceptionEvent(error, endMs)],
      });

    const failed = totals.failed > 0 || totals.failedFiles > 0 || unhandled.length > 0 || reason === "failed";
    spans.unshift({
      traceId,
      spanId: runId,
      name: `vitest ${pkg}`,
      kind: 1,
      startTimeUnixNano: nanos(runStart),
      endTimeUnixNano: nanos(endMs),
      attributes: attributes({
        "test.suite.name": pkg,
        "test.suite.run.status": reason === "interrupted" ? "aborted" : failed ? "failure" : "success",
        "test.passed": totals.passed,
        "test.failed": totals.failed,
        "test.skipped": totals.skipped,
        "test.files": totals.files,
        "test.failed_files": totals.failedFiles,
        "vcs.uncommitted_files": checkout.uncommitted,
      }),
      status: failed
        ? {
            code: 2,
            message: totals.failed
              ? `${totals.failed} of ${totals.passed + totals.failed} tests failed`
              : unhandled.length
                ? `${unhandled.length} unhandled error${unhandled.length === 1 ? "" : "s"}`
                : `${totals.failedFiles} file${totals.failedFiles === 1 ? "" : "s"} failed`,
          }
        : { code: 0 },
    });

    return {
      resourceSpans: [
        {
          resource: {
            attributes: attributes({
              "service.name": "vitest",
              "service.namespace": `${slug(checkout.repo) || "tests"}-tests`,
              "deployment.environment.name": "test",
              "vcs.repository.name": checkout.repo,
              "vcs.ref.head.name": checkout.branch,
              "vcs.ref.head.revision": checkout.revision,
              "process.runtime.name": "nodejs",
              "process.runtime.version": process.versions.node,
            }),
          },
          scopeSpans: [{ scope: { name: "@hakeee/otel/vitest" }, spans }],
        },
      ],
    };
  }

  private testSpan(test: TestCase, traceId: string, parentSpanId: string, file: string): OtlpSpan {
    const result = test.result();
    const diag = test.diagnostic()!;
    const errors = result.errors ?? [];
    const failed = result.state === "failed";
    return {
      traceId,
      spanId: hex(8),
      parentSpanId,
      name: `test ${test.fullName}`,
      kind: 1,
      startTimeUnixNano: nanos(diag.startTime),
      endTimeUnixNano: nanos(diag.startTime + diag.duration),
      attributes: attributes({
        "test.case.name": test.fullName,
        "test.case.result.status": failed ? "fail" : "pass",
        "code.file.path": file,
        "code.line.number": lineIn(test.module.moduleId, errors) ?? test.location?.line,
        "test.slow": diag.duration >= this.slowMs,
        "test.flaky": diag.flaky,
        "test.retries": diag.retryCount || undefined,
        // What a viewer can show without opening the span's events: what was expected and what came, on one line.
        "test.expected": failed ? flat(errors[0]?.expected) : undefined,
        "test.actual": failed ? flat(errors[0]?.actual) : undefined,
      }),
      status: failed ? { code: 2, message: cut(errors[0]?.message ?? "failed", 500) } : { code: 0 },
      ...(errors.length && failed ? { events: errors.map((e) => exceptionEvent(e, diag.startTime + diag.duration)) } : {}),
    };
  }
}
