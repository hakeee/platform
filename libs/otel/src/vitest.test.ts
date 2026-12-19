import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tracesEndpoint } from "./vitest.js";

type Attr = { key: string; value: Record<string, unknown> };
type Span = {
  name: string;
  spanId: string;
  parentSpanId?: string;
  traceId: string;
  status: { code: number; message?: string };
  attributes: Attr[];
  events?: { name: string; attributes: Attr[] }[];
};
type Body = { resourceSpans: { resource: { attributes: Attr[] }; scopeSpans: { spans: Span[] }[] }[] };

const attr = (list: Attr[], key: string) => {
  const value = list.find((a) => a.key === key)?.value;
  return value && (value.stringValue ?? value.boolValue ?? value.intValue ?? value.doubleValue);
};

describe("tracesEndpoint", () => {
  it("is on only when an OTLP endpoint is set and telemetry isn't switched off", () => {
    expect(tracesEndpoint({})).toBeUndefined();
    expect(tracesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318/" })).toBe("http://127.0.0.1:4318/v1/traces");
    expect(tracesEndpoint({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://c/t", OTEL_EXPORTER_OTLP_ENDPOINT: "http://x" })).toBe("http://c/t");
    expect(tracesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://x", OTEL_SDK_DISABLED: "true" })).toBeUndefined();
    expect(tracesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://x", OTEL_TRACES_EXPORTER: "none" })).toBeUndefined();
  });
});

describe("a real run", () => {
  let collector: Server;
  const received: { headers: Record<string, unknown>; body: Body }[] = [];
  let exitCode: number | null;

  beforeAll(async () => {
    collector = createServer((request, response) => {
      let text = "";
      request.on("data", (chunk) => (text += chunk));
      request.on("end", () => {
        received.push({ headers: request.headers, body: JSON.parse(text) });
        response.end("{}");
      });
    });
    await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("VITEST") && k !== "NODE_OPTIONS"));
    const child = spawn(process.execPath, [fileURLToPath(new URL("vitest.mjs", import.meta.resolve("vitest/package.json"))), "run"], {
      cwd: fileURLToPath(new URL("../test-fixtures/vitest/", import.meta.url)),
      env: {
        ...env,
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(collector.address() as AddressInfo).port}`,
        OTEL_EXPORTER_OTLP_HEADERS: "authorization=Bearer%20t0ken",
      },
      stdio: "ignore",
    });
    exitCode = await new Promise((resolve) => child.on("exit", resolve));
  }, 60_000);
  afterAll(() => collector?.close());

  it("sends the run as one trace: the run, its file, and the tests worth a look", () => {
    expect(exitCode).toBe(1); // a test failed, and the reporter didn't change that
    expect(received).toHaveLength(1);
    expect(received[0]!.headers.authorization).toBe("Bearer t0ken");
    const [resourceSpans] = received[0]!.body.resourceSpans;
    const resource = resourceSpans!.resource.attributes;
    expect(attr(resource, "service.name")).toBe("vitest");
    expect(attr(resource, "service.namespace")).toBe("platform-checks");
    expect(attr(resource, "vcs.ref.head.revision")).toMatch(/^[0-9a-f]{12}$/);

    const spans = resourceSpans!.scopeSpans[0]!.spans;
    expect(new Set(spans.map((s) => s.traceId)).size).toBe(1);
    const run = spans.find((s) => s.name === "vitest vitest")!;
    expect(run.status).toEqual({ code: 2, message: "1 of 4 tests failed" });
    expect(attr(run.attributes, "test.passed")).toBe("3");
    expect(attr(run.attributes, "test.skipped")).toBe("1");
    expect(attr(run.attributes, "check.kind")).toBe("test");

    const file = spans.find((s) => s.name === "test file sample.check.ts")!;
    expect(file.parentSpanId).toBe(run.spanId);
    expect(file.status.code).toBe(2);

    const tests = spans.filter((s) => s.parentSpanId === file.spanId);
    expect(tests.map((s) => s.name).sort()).toEqual(["test sums > compares objects", "test sums > passes on the second try", "test sums > takes its time"]);
    const failed = tests.find((s) => s.name === "test sums > compares objects")!;
    expect(failed.status.code).toBe(2);
    expect(failed.status.message).toContain("expected");
    expect(attr(failed.attributes, "code.line.number")).toBe("7");
    expect(attr(failed.attributes, "test.expected")).toBe('{ "currency": "CZK", "total": 4, }');
    expect(attr(failed.attributes, "test.actual")).toBe('{ "currency": "CZK", "total": 3, }');
    const exception = failed.events!.find((e) => e.name === "exception")!;
    expect(attr(exception.attributes, "exception.type")).toBe("AssertionError");
    expect(attr(exception.attributes, "test.error.diff")).toContain("total");
    expect(attr(tests.find((s) => s.name.endsWith("takes its time"))!.attributes, "test.slow")).toBe(true);
    expect(attr(tests.find((s) => s.name.endsWith("second try"))!.attributes, "test.flaky")).toBe(true);
  });
});
