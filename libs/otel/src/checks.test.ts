import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checksHost, parseDiagnostics } from "./checks.js";

type Attr = { key: string; value: Record<string, unknown> };
type Span = { name: string; spanId: string; parentSpanId?: string; status: { code: number; message?: string }; attributes: Attr[] };
type Body = { resourceSpans: { resource: { attributes: Attr[] }; scopeSpans: { spans: Span[] }[] }[] };

const attr = (list: Attr[], key: string) => {
  const value = list.find((a) => a.key === key)?.value;
  return value && (value.stringValue ?? value.boolValue ?? value.intValue ?? value.doubleValue);
};

describe("parseDiagnostics", () => {
  it("reads plain output, with a reason's further lines", () => {
    const output = [
      "src/a.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/b.ts(10,1): error TS2345: Argument of type '{ x: 1; }' is not assignable to parameter of type 'Y'.",
      "  Object literal may only specify known properties.",
      "Found 2 errors.",
    ].join("\n");
    expect(parseDiagnostics(output)).toEqual([
      { file: "src/a.ts", line: 3, column: 5, code: "TS2322", message: "Type 'string' is not assignable to type 'number'." },
      {
        file: "src/b.ts",
        line: 10,
        column: 1,
        code: "TS2345",
        message: "Argument of type '{ x: 1; }' is not assignable to parameter of type 'Y'. Object literal may only specify known properties.",
      },
    ]);
  });

  it("reads pretty output, colours and source excerpts left out", () => {
    const output = [
      "\x1b[96msrc/a.ts\x1b[0m:\x1b[93m3\x1b[0m:\x1b[93m5\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType 'string' is not assignable to type 'number'.",
      "",
      "\x1b[7m3\x1b[0m const total: number = 'three';",
      "",
      "Found 1 error in src/a.ts\x1b[90m:3\x1b[0m",
    ].join("\n");
    expect(parseDiagnostics(output)).toEqual([
      { file: "src/a.ts", line: 3, column: 5, code: "TS2322", message: "Type 'string' is not assignable to type 'number'." },
    ]);
  });

  it("names a repo's checks host", () => {
    expect(checksHost("HodnyPes")).toBe("hodnypes-checks");
    expect(checksHost("")).toBe("repo-checks");
  });
});

describe("otel-tsc", () => {
  let collector: Server;
  const received: Body[] = [];
  let exitCode: number | null;
  let output = "";

  beforeAll(async () => {
    collector = createServer((request, response) => {
      let text = "";
      request.on("data", (chunk) => (text += chunk));
      request.on("end", () => {
        received.push(JSON.parse(text));
        response.end("{}");
      });
    });
    await new Promise<void>((resolve) => collector.listen(0, "127.0.0.1", resolve));
    const child = spawn(process.execPath, [fileURLToPath(new URL("../bin/otel-tsc.mjs", import.meta.url)), "-p", "tsconfig.json"], {
      cwd: fileURLToPath(new URL("../test-fixtures/tsc/", import.meta.url)),
      env: { ...process.env, OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(collector.address() as AddressInfo).port}` },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => (output += chunk));
    exitCode = await new Promise((resolve) => child.on("exit", resolve));
  }, 60_000);
  afterAll(() => collector?.close());

  it("passes tsc's output and exit code through and sends the run with its errors", () => {
    expect(exitCode).not.toBe(0);
    expect(output).toContain("error TS2322");
    expect(received).toHaveLength(1);
    const [resourceSpans] = received[0]!.resourceSpans;
    expect(attr(resourceSpans!.resource.attributes, "service.name")).toBe("tsc");
    expect(attr(resourceSpans!.resource.attributes, "service.namespace")).toBe("platform-checks");
    const spans = resourceSpans!.scopeSpans[0]!.spans;
    const run = spans.find((s) => s.name === "tsc tsc-fixture")!;
    expect(run.status).toEqual({ code: 2, message: "2 type errors in 1 file" });
    expect(attr(run.attributes, "check.kind")).toBe("typecheck");
    expect(attr(run.attributes, "tsc.errors")).toBe("2");
    const errors = spans.filter((s) => s.parentSpanId === run.spanId);
    expect(errors.map((s) => s.name).sort()).toEqual(["TS2322 src/sample.ts", "TS2339 src/sample.ts"]);
    const typo = errors.find((s) => s.name.startsWith("TS2339"))!;
    expect(attr(typo.attributes, "code.line.number")).toBe("5");
    expect(typo.status.message).toContain("nmae");
  });
});
