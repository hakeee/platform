import { propagation, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineContract } from "../contract.js";
import { createWebHost, memoryHistory, webModule } from "./index.js";
import { routeOf } from "./telemetry.js";

const exporter = new InMemorySpanExporter();
const processor = new SimpleSpanProcessor({ exporter });
beforeAll(() => {
  trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [processor] }));
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
});
afterAll(() => {
  trace.disable();
  propagation.disable();
});
beforeEach(() => exporter.reset());

const spans = async (): Promise<ReadableSpan[]> => {
  await processor.forceFlush();
  return exporter.getFinishedSpans();
};

const clientsContract = defineContract({
  id: "clients",
  version: 1,
  queries: { get: { input: z.object({ id: z.number() }), output: z.object({ name: z.string() }) } },
  commands: { rename: { input: z.object({ id: z.number(), name: z.string() }), output: z.object({}) } },
  pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } },
});
const clientsWeb = webModule({ contract: clientsContract }).define({ pages: { detail: () => null } });

function hostWith(status = 200) {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const host = createWebHost({
    modules: [clientsWeb],
    baseUrl: "/m",
    history: memoryHistory("/clients/4"),
    fetch: async (input, init) => {
      sent.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(JSON.stringify(status < 400 ? { name: "Anna" } : { error: "nope" }), { status });
    },
  });
  return { host, sent };
}

describe("browser spans", () => {
  it("gives each operation call a client span and sends its traceparent", async () => {
    const { host, sent } = hostWith();
    await host.rpc("clients", "get", { id: 4 });
    const [span] = await spans();
    expect(span!.name).toBe("clients.get");
    expect(span!.kind).toBe(SpanKind.CLIENT);
    expect(span!.attributes).toMatchObject({
      "hakeee.contract": "clients",
      "hakeee.operation": "get",
      "hakeee.operation.kind": "query",
      "hakeee.page": "clients.detail",
      "http.response.status_code": 200,
    });
    const { traceId, spanId } = span!.spanContext();
    expect(sent[0]!.headers.traceparent).toBe(`00-${traceId}-${spanId}-01`);
    expect(sent[0]!.headers["content-type"]).toBe("application/json");
  });

  it("names the page, never its href with the record's id or the input", async () => {
    const { host } = hostWith();
    await host.rpc("clients", "rename", { id: 4, name: "Anna Nováková" });
    const [span] = await spans();
    expect(span!.attributes["hakeee.operation.kind"]).toBe("command");
    expect(JSON.stringify(span!.attributes)).not.toMatch(/clients\/4|Nováková/);
  });

  it("marks server failures, and leaves the caller's refusals as they are", async () => {
    await expect(hostWith(500).host.rpc("clients", "get", { id: 4 })).rejects.toThrow();
    await expect(hostWith(403).host.rpc("clients", "get", { id: 4 })).rejects.toThrow();
    const [failed, refused] = await spans();
    expect(failed!.status.code).toBe(SpanStatusCode.ERROR);
    expect(refused!.status.code).toBe(SpanStatusCode.UNSET);
    expect(refused!.attributes["http.response.status_code"]).toBe(403);
  });

  it("traces module routes by method and path, without the query", async () => {
    const { host, sent } = hostWith();
    await host.post("/files/upload?ref=client:4&name=passport.pdf", new Blob(["x"], { type: "application/pdf" }));
    const [span] = await spans();
    expect(span!.name).toBe("POST /files/upload");
    expect(sent[0]!.headers).toMatchObject({ "content-type": "application/pdf", traceparent: expect.stringMatching(/^00-/) });
    expect(routeOf("/files/download/7#x")).toBe("/files/download/7");
  });
});
