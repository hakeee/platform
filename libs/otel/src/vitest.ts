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
 * Resource and sending are checks.ts's: `service.name` vitest under the repo's `<repo>-checks` host (beside its dev
 * servers and its typechecks), the checkout on the resource, and on the run span `check.kind` test, `check.package`
 * and how many files differ from that revision (`vcs.uncommitted_files`), so a failure on uncommitted work is told
 * apart from one on a commit. Sent when the run ends, within 3 s; a Collector that's down never fails the tests.
 */
import type { Reporter, SerializedError, TestCase, TestModule, TestRunEndReason, TestSpecification, Vitest } from "vitest/node";
import { attributes, checkoutOf, checkTrace, cut, hex, nanos, packageName, sendTrace, tracesEndpoint, type OtlpSpan } from "./checks.js";

export { checkoutOf, tracesEndpoint };

export interface OtelReporterOptions {
  /** Tests at least this slow (ms) get a span even when they pass (default 1000). */
  slowMs?: number;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /** Where git and package.json are read (default the vitest root). */
  cwd?: string;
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
    if (!tracesEndpoint(this.env)) return;
    await sendTrace(this.trace(modules, unhandled, reason, Date.now()), "@hakeee/otel/vitest", this.env, this.doFetch);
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
        "check.kind": "test",
        "check.package": pkg,
        "check.status": reason === "interrupted" ? "aborted" : failed ? "failure" : "success",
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

    return checkTrace("vitest", checkout, spans);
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
