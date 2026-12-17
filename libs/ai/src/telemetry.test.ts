import { trace, SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GenerateRequest, Provider } from "./index.js";
import { traceProvider } from "./telemetry.js";

const exporter = new InMemorySpanExporter();
const processor = new SimpleSpanProcessor({ exporter });
beforeAll(() => void trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [processor] })));
afterAll(() => trace.disable());
beforeEach(() => exporter.reset());

const spans = async (): Promise<ReadableSpan[]> => {
  await processor.forceFlush();
  return exporter.getFinishedSpans();
};

/** Everything a span carries out of the process. */
const exported = (span: ReadableSpan) => JSON.stringify([span.name, span.attributes, span.status, span.events, span.links]);

const secret = "Anna's dog bit the neighbour";
const request: GenerateRequest = { messages: [{ role: "user", content: secret }], temperature: 0.2, maxTokens: 300 };

function fake(options: { fail?: boolean; chunks?: string[] } = {}): Provider {
  return {
    id: "ollama",
    kind: "local",
    model: "qwen3.6",
    async generate() {
      if (options.fail) throw new Error(`upstream said: ${secret}`);
      return { text: `about ${secret}`, provider: "ollama", model: "qwen3.6:q4", promptTokens: 42, completionTokens: 7 };
    },
    async *stream() {
      for (const chunk of options.chunks ?? ["a", "b", "c"]) {
        if (options.fail) throw new Error(`upstream said: ${secret}`);
        yield chunk;
      }
    },
  };
}

describe("traceProvider", () => {
  it("records a chat span with the model, settings and tokens, never the text", async () => {
    const result = await traceProvider(fake()).generate(request);
    expect(result.text).toContain("about");
    const [span] = await spans();
    expect(span!.name).toBe("chat qwen3.6");
    expect(span!.kind).toBe(SpanKind.CLIENT);
    expect(span!.attributes).toMatchObject({
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": "ollama",
      "gen_ai.request.model": "qwen3.6",
      "gen_ai.request.temperature": 0.2,
      "gen_ai.request.max_tokens": 300,
      "gen_ai.output.type": "text",
      "gen_ai.response.model": "qwen3.6:q4",
      "gen_ai.usage.input_tokens": 42,
      "gen_ai.usage.output_tokens": 7,
      "hakeee.ai.kind": "local",
    });
    expect(exported(span!)).not.toContain("neighbour");
  });

  it("marks failures by class only, since a provider's message can echo the request", async () => {
    await expect(traceProvider(fake({ fail: true })).generate(request)).rejects.toThrow("upstream");
    const [span] = await spans();
    expect(span!.status).toEqual({ code: SpanStatusCode.ERROR, message: "Error" });
    expect(span!.attributes["error.type"]).toBe("Error");
    expect(exported(span!)).not.toContain("neighbour");
  });

  it("spans a whole stream, with its chunks and time to the first", async () => {
    const out: string[] = [];
    for await (const chunk of traceProvider(fake()).stream!(request)) out.push(chunk);
    expect(out).toEqual(["a", "b", "c"]);
    const [span] = await spans();
    expect(span!.attributes).toMatchObject({ "hakeee.ai.streamed": true, "hakeee.ai.chunks": 3 });
    expect(span!.attributes["hakeee.ai.time_to_first_chunk"]).toBeTypeOf("number");
  });

  it("ends the span when the reader stops early", async () => {
    for await (const chunk of traceProvider(fake({ chunks: ["a", "b", "c", "d"] })).stream!(request)) if (chunk === "b") break;
    const [span] = await spans();
    expect(span!.attributes["hakeee.ai.chunks"]).toBe(2);
    expect(span!.status.code).toBe(SpanStatusCode.UNSET);
  });

  it("keeps the provider's other properties and wraps only once", async () => {
    const traced = traceProvider(fake());
    expect([traced.id, traced.kind, traced.model]).toEqual(["ollama", "local", "qwen3.6"]);
    expect(traceProvider(traced)).toBe(traced);
  });
});
