/**
 * OpenTelemetry in the browser, for apps on the platform:
 *
 *   import { startWebTelemetry } from "@hakeee/otel/web";
 *   void startWebTelemetry({ url: "/m/_otel" });   // where the app mounted otelRelay
 *
 * It asks the relay first (`GET <url>/config`) and loads nothing unless the server has
 * telemetry on, so apps keep the call in production at no cost. When on, it registers a
 * tracer provider, the W3C propagator and a batching exporter to `<url>/v1/traces`;
 * module-host's web host then gives every call a span and a `traceparent` (its
 * DESIGN.md "Telemetry"). Spans are flushed when the tab is hidden.
 *
 * `errors: true` also records uncaught errors and rejections, as a `browser.error` span with
 * the error's class, its message (cut to 300 characters) and its stack.
 */
import { context, propagation, SpanKind, SpanStatusCode, trace, type Attributes } from "@opentelemetry/api";

export interface WebTelemetryOptions {
  /** Where the app mounted `otelRelay` (same origin), e.g. `/m/_otel`. */
  url: string;
  /** Record uncaught errors and unhandled rejections (default true). */
  errors?: boolean;
  /** Extra resource attributes; the relay replaces anything that names the service or host. */
  attributes?: Attributes;
  fetch?: typeof fetch;
}

export interface WebTelemetry {
  /** Sends what's buffered now. */
  flush(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface RelayConfig {
  enabled: boolean;
  serviceName?: string;
}

/** Starts browser telemetry when the server has it on; undefined otherwise (nothing loaded). */
export async function startWebTelemetry(options: WebTelemetryOptions): Promise<WebTelemetry | undefined> {
  const base = options.url.replace(/\/$/, "");
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  let config: RelayConfig;
  try {
    const response = await doFetch(`${base}/config`, { credentials: "include" });
    if (!response.ok) return undefined;
    config = (await response.json()) as RelayConfig;
  } catch {
    return undefined;
  }
  if (!config.enabled) return undefined;

  const [{ TracerProvider, BatchSpanProcessor, StackContextManager }, { W3CTraceContextPropagator }, { resourceFromAttributes }, { OTLPTraceExporter }] =
    await Promise.all([
      import("@opentelemetry/sdk-trace"),
      import("@opentelemetry/core"),
      import("@opentelemetry/resources"),
      import("@opentelemetry/exporter-trace-otlp-http"),
    ]);

  const exporter = new OTLPTraceExporter({ url: `${base}/v1/traces` });
  const processor = new BatchSpanProcessor({ exporter, scheduledDelayMillis: 2000, maxExportBatchSize: 256, maxQueueSize: 2048 });
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": config.serviceName ?? "web", ...options.attributes }),
    spanProcessors: [processor],
  });
  context.setGlobalContextManager(new StackContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(provider);

  const cleanups: (() => void)[] = [];
  const target = globalThis as unknown as {
    addEventListener?: (type: string, listener: (event: unknown) => void) => void;
    removeEventListener?: (type: string, listener: (event: unknown) => void) => void;
    document?: {
      visibilityState?: string;
      addEventListener(type: string, listener: () => void): void;
      removeEventListener(type: string, listener: () => void): void;
    };
    location?: { pathname?: string };
  };
  const onHidden = () => {
    if (target.document?.visibilityState === "hidden") void provider.forceFlush();
  };
  target.document?.addEventListener("visibilitychange", onHidden);
  cleanups.push(() => target.document?.removeEventListener("visibilitychange", onHidden));

  if (options.errors !== false && target.addEventListener) {
    const onError = (event: unknown) => recordError((event as { error?: unknown; message?: string }).error ?? (event as { message?: string }).message);
    const onRejection = (event: unknown) => recordError((event as { reason?: unknown }).reason);
    target.addEventListener("error", onError);
    target.addEventListener("unhandledrejection", onRejection);
    cleanups.push(() => {
      target.removeEventListener?.("error", onError);
      target.removeEventListener?.("unhandledrejection", onRejection);
    });
  }

  return {
    flush: () => provider.forceFlush(),
    async shutdown() {
      for (const cleanup of cleanups) cleanup();
      await provider.shutdown();
      trace.disable();
      propagation.disable();
      context.disable();
    },
  };
}

/** An uncaught error as a zero-length `browser.error` span. */
export function recordError(error: unknown): void {
  const span = trace.getTracer("@hakeee/otel/web").startSpan("browser.error", { kind: SpanKind.INTERNAL });
  const type = error instanceof Error ? error.name : typeof error;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  span.setAttribute("exception.type", type);
  if (message) span.setAttribute("exception.message", message.slice(0, 300));
  if (error instanceof Error && error.stack) span.setAttribute("exception.stacktrace", error.stack.slice(0, 4000));
  span.setStatus({ code: SpanStatusCode.ERROR, message: type });
  span.end();
}
