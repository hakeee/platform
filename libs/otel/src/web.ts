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
 *
 * `vitals: true` (the default) records the page's Core Web Vitals with Google's `web-vitals`, loaded only
 * when telemetry is on: a `web-vital <LCP|INP|CLS|FCP|TTFB>` span per measurement whose duration is the
 * measured time (so a viewer's p95 by name or by `url.path` is the page's p95), with `web_vital.value`,
 * `web_vital.rating` (good, needs-improvement, poor) and `url.path`. CLS has no unit: a zero-length span
 * with its score in `web_vital.value`. LCP, CLS and INP are final when the tab is hidden, and are sent then.
 *
 * `telemetryState.set({ "vault.unlocked": false })` puts the tab's state on every span and, as
 * baggage, on the server's spans of its calls (`client.app.vault.unlocked`): state.ts.
 */
import { context, propagation, SpanKind, SpanStatusCode, trace, type Attributes } from "@opentelemetry/api";
import { StateBaggagePropagator, StateSampler } from "./state.js";

export { telemetryState, TelemetryState, type StateValue } from "./state.js";

export interface WebTelemetryOptions {
  /** Where the app mounted `otelRelay` (same origin), e.g. `/m/_otel`. */
  url: string;
  /** Record uncaught errors and unhandled rejections (default true). */
  errors?: boolean;
  /** Record Core Web Vitals: LCP, INP, CLS, FCP, TTFB (default true). */
  vitals?: boolean;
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

  const [
    { TracerProvider, BatchSpanProcessor, StackContextManager, AlwaysOnSampler, ParentBasedSampler },
    { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator },
    { resourceFromAttributes },
    { OTLPTraceExporter },
  ] = await Promise.all([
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
    // The tab's state (`telemetryState`) on every span it starts.
    sampler: new StateSampler(new ParentBasedSampler({ root: new AlwaysOnSampler() })),
  });
  context.setGlobalContextManager(new StackContextManager().enable());
  // Calls through module-host's web host go to the app's own server: they carry the trace and
  // the tab's state as baggage, which the server records as `client.app.*`.
  propagation.setGlobalPropagator(
    new CompositePropagator({
      propagators: [new W3CTraceContextPropagator(), new StateBaggagePropagator({ propagate: true }, new W3CBaggagePropagator())],
    }),
  );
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

  if (options.vitals !== false && target.document) {
    // Reported late (LCP, CLS and INP when the tab is hidden): flush right away then, the tab may be going.
    const report = (metric: VitalMetric) => {
      recordVital(metric, target.location?.pathname);
      if (target.document?.visibilityState === "hidden") void provider.forceFlush();
    };
    void import("web-vitals")
      .then(({ onLCP, onINP, onCLS, onFCP, onTTFB }) => {
        for (const on of [onLCP, onINP, onCLS, onFCP, onTTFB]) on(report);
      })
      .catch(() => {
        /* without web-vitals, no vitals */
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

/** What `web-vitals` reports (the part recorded). */
export interface VitalMetric {
  name: string;
  value: number;
  rating: string;
  id?: string;
  navigationType?: string;
}

/**
 * A Core Web Vital as a `web-vital <name>` span ending now: timings (LCP, INP, FCP, TTFB, in ms) last as long as
 * the value, CLS (a score) is zero-length.
 */
export function recordVital(metric: VitalMetric, path?: string): void {
  const end = Date.now();
  const timing = metric.name !== "CLS";
  const span = trace.getTracer("@hakeee/otel/web").startSpan(`web-vital ${metric.name}`, {
    kind: SpanKind.INTERNAL,
    startTime: timing ? end - Math.max(0, metric.value) : end,
    attributes: {
      "web_vital.name": metric.name,
      "web_vital.value": Math.round(metric.value * 1000) / 1000,
      "web_vital.rating": metric.rating,
      ...(metric.navigationType ? { "web_vital.navigation_type": metric.navigationType } : {}),
      ...(metric.id ? { "web_vital.id": metric.id } : {}),
      ...(path ? { "url.path": path } : {}),
    },
  });
  span.end(end);
}
