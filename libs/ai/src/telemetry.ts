/**
 * OpenTelemetry for model calls, after the GenAI semantic conventions: a client span
 * `chat <model>` per generate or stream, and the `gen_ai.client.*` metrics. Only the
 * API is used, so nothing happens until the app starts an SDK (`@hakeee/otel/register`).
 *
 * Never recorded: prompts, messages, answers or JSON schemas. Only the model, the
 * provider, the settings asked for, token counts and timings.
 *
 * The GenAI conventions are still in development (their own repository since 2026);
 * every name they define is in `genAi` below, so a rename is a one-line change.
 */
import { context, metrics, SpanKind, SpanStatusCode, trace, type Attributes, type Span } from "@opentelemetry/api";
import type { GenerateRequest, GenerateResult, Provider } from "./index.js";

const SCOPE = "@hakeee/ai";

export const genAi = {
  operation: "gen_ai.operation.name",
  provider: "gen_ai.provider.name",
  requestModel: "gen_ai.request.model",
  temperature: "gen_ai.request.temperature",
  maxTokens: "gen_ai.request.max_tokens",
  outputType: "gen_ai.output.type",
  responseModel: "gen_ai.response.model",
  inputTokens: "gen_ai.usage.input_tokens",
  outputTokens: "gen_ai.usage.output_tokens",
  tokenType: "gen_ai.token.type",
  durationMetric: "gen_ai.client.operation.duration",
  tokenMetric: "gen_ai.client.token.usage",
} as const;

/** Platform attributes beside the conventions'. */
export const aiAttr = {
  kind: "hakeee.ai.kind",
  streamed: "hakeee.ai.streamed",
  timeToFirstChunk: "hakeee.ai.time_to_first_chunk",
  chunks: "hakeee.ai.chunks",
} as const;

const tracer = () => trace.getTracer(SCOPE);
let durations: ReturnType<ReturnType<typeof metrics.getMeter>["createHistogram"]> | undefined;
let tokens: ReturnType<ReturnType<typeof metrics.getMeter>["createHistogram"]> | undefined;
const instruments = () => {
  const meter = metrics.getMeter(SCOPE);
  durations ??= meter.createHistogram(genAi.durationMetric, {
    unit: "s",
    description: "Time a model call took",
    advice: { explicitBucketBoundaries: [0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92] },
  });
  tokens ??= meter.createHistogram(genAi.tokenMetric, {
    unit: "{token}",
    description: "Tokens used per model call",
    advice: { explicitBucketBoundaries: [1, 4, 16, 64, 256, 1024, 4096, 16384, 65536, 262144] },
  });
  return { durations, tokens };
};

function requestAttributes(provider: Provider, request: GenerateRequest): Attributes {
  const attributes: Attributes = {
    [genAi.operation]: "chat",
    [genAi.provider]: provider.id,
    [genAi.requestModel]: provider.model,
    [genAi.outputType]: request.jsonSchema ? "json" : "text",
    [aiAttr.kind]: provider.kind,
  };
  if (request.temperature !== undefined) attributes[genAi.temperature] = request.temperature;
  if (request.maxTokens !== undefined) attributes[genAi.maxTokens] = request.maxTokens;
  return attributes;
}

/** The metric attributes: low-cardinality ones only. */
const metricAttributes = (provider: Provider, errorType?: string): Attributes => ({
  [genAi.operation]: "chat",
  [genAi.provider]: provider.id,
  [genAi.requestModel]: provider.model,
  ...(errorType ? { "error.type": errorType } : {}),
});

function fail(span: Span, error: unknown): string {
  const type = error instanceof Error ? (error.name === "AbortError" || error.name === "TimeoutError" ? error.name : error.constructor.name) : typeof error;
  span.setAttribute("error.type", type);
  // A provider's message can quote the request (its body echoed back), so only the class goes in.
  span.setStatus({ code: SpanStatusCode.ERROR, message: type });
  return type;
}

/**
 * The same provider, traced. Safe to apply twice (the second wrap is a no-op) and to
 * providers of any kind; `limitProvider` around it still decides who waits.
 */
export function traceProvider<P extends Provider>(provider: P): P {
  if ((provider as { [TRACED]?: true })[TRACED]) return provider;
  const name = `chat ${provider.model}`;

  const generate = (request: GenerateRequest): Promise<GenerateResult> => {
    const started = performance.now();
    return tracer().startActiveSpan(name, { kind: SpanKind.CLIENT, attributes: requestAttributes(provider, request) }, async (span) => {
      let errorType: string | undefined;
      try {
        const result = await provider.generate(request);
        span.setAttribute(genAi.responseModel, result.model);
        if (result.promptTokens !== undefined) span.setAttribute(genAi.inputTokens, result.promptTokens);
        if (result.completionTokens !== undefined) span.setAttribute(genAi.outputTokens, result.completionTokens);
        const { tokens: usage } = instruments();
        if (result.promptTokens !== undefined) usage.record(result.promptTokens, { ...metricAttributes(provider), [genAi.tokenType]: "input" });
        if (result.completionTokens !== undefined) usage.record(result.completionTokens, { ...metricAttributes(provider), [genAi.tokenType]: "output" });
        return result;
      } catch (error) {
        errorType = fail(span, error);
        throw error;
      } finally {
        span.end();
        instruments().durations.record((performance.now() - started) / 1000, metricAttributes(provider, errorType));
      }
    });
  };

  const stream = provider.stream
    ? (request: GenerateRequest): AsyncIterable<string> => ({
        [Symbol.asyncIterator]() {
          const started = performance.now();
          const span = tracer().startSpan(name, { kind: SpanKind.CLIENT, attributes: { ...requestAttributes(provider, request), [aiAttr.streamed]: true } });
          // The provider's own requests (fetch, through the SDK's undici instrumentation) become children.
          const inSpan = trace.setSpan(context.active(), span);
          const inner = context.with(inSpan, () => provider.stream!(request)[Symbol.asyncIterator]());
          let chunks = 0;
          let done = false;
          const finish = (error?: unknown) => {
            if (done) return;
            done = true;
            const errorType = error === undefined ? undefined : fail(span, error);
            span.setAttribute(aiAttr.chunks, chunks);
            span.end();
            instruments().durations.record((performance.now() - started) / 1000, metricAttributes(provider, errorType));
          };
          return {
            async next() {
              try {
                const step = await context.with(inSpan, () => inner.next());
                if (step.done) finish();
                else if (chunks++ === 0) span.setAttribute(aiAttr.timeToFirstChunk, (performance.now() - started) / 1000);
                return step;
              } catch (error) {
                finish(error);
                throw error;
              }
            },
            async return(value?: unknown) {
              // The reader stopped early (a closed tab, a cancel): the call ends here.
              finish();
              return (await inner.return?.(value)) ?? { done: true, value: undefined };
            },
          };
        },
      })
    : undefined;

  const traced = Object.create(provider) as P;
  Object.defineProperty(traced, "generate", { value: generate });
  if (stream) Object.defineProperty(traced, "stream", { value: stream });
  Object.defineProperty(traced, TRACED, { value: true });
  return traced;
}

const TRACED = Symbol.for("@hakeee/ai.traced");
