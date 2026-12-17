/**
 * Minimal OpenTelemetry-shaped tracing for the AI web/server pair: spans created in the
 * browser (dictation, drafts) are batched to the module's /ai/telemetry route, which stores
 * recent spans for the settings diagnostics view and forwards them as real OTLP/JSON when
 * OTEL_EXPORTER_OTLP_ENDPOINT is set on the server. No SDK dependency: the wire shape matches
 * OTLP traces, and telemetry must never break the feature it measures (every failure is swallowed).
 */

export type SpanAttributes = Record<string, string | number | boolean>;

export interface TelemetryEvent {
  name: string;
  timeUnixMs: number;
  attributes: SpanAttributes;
}

export interface TelemetrySpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeUnixMs: number;
  endTimeUnixMs: number | null;
  status: "ok" | "error" | "unset";
  attributes: SpanAttributes;
  events: TelemetryEvent[];
}

export interface TelemetryHandle {
  event(name: string, attributes?: SpanAttributes): void;
  end(status?: "ok" | "error", attributes?: SpanAttributes): void;
}

function hexId(bytes: number): string {
  const buf = new Uint8Array(bytes);
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  if (cryptoObj?.getRandomValues) cryptoObj.getRandomValues(buf);
  else for (let i = 0; i < bytes; i++) buf[i] = Math.floor(Math.random() * 256);
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function createTelemetryClient(options: { endpoint: string; fetchFn?: typeof fetch; batchMs?: number; maxQueue?: number }): {
  span(name: string, attributes?: SpanAttributes): TelemetryHandle;
  flush(): Promise<void>;
  destroy(): void;
} {
  const fetchFn = options.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const batchMs = options.batchMs ?? 2000;
  const maxQueue = options.maxQueue ?? 200;
  const queue: TelemetrySpan[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = async (): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!queue.length) return;
    const spans = queue.splice(0, queue.length);
    const body = JSON.stringify({ spans });
    try {
      const beacon = (globalThis.navigator as Navigator | undefined)?.sendBeacon;
      if (typeof beacon === "function" && beacon(options.endpoint, new Blob([body], { type: "application/json" }))) return;
    } catch {
      /* fall through to fetch */
    }
    try {
      await fetchFn(options.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        keepalive: true,
      });
    } catch {
      /* telemetry is best-effort */
    }
  };
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => void flush(), batchMs);
    (timer as unknown as { unref?: () => void })?.unref?.();
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") void flush();
  };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);

  return {
    span(name, attributes = {}) {
      const span: TelemetrySpan = {
        traceId: hexId(16),
        spanId: hexId(8),
        name,
        startTimeUnixMs: Date.now(),
        endTimeUnixMs: null,
        status: "unset",
        attributes: { ...attributes },
        events: [],
      };
      let ended = false;
      return {
        event(eventName, eventAttributes = {}) {
          if (ended) return;
          span.events.push({ name: eventName, timeUnixMs: Date.now(), attributes: { ...eventAttributes } });
        },
        end(status = "ok", endAttributes = {}) {
          if (ended) return;
          ended = true;
          span.endTimeUnixMs = Date.now();
          span.status = status;
          Object.assign(span.attributes, endAttributes);
          queue.push(span);
          if (queue.length > maxQueue) queue.splice(0, queue.length - maxQueue);
          schedule();
        },
      };
    },
    flush,
    destroy() {
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      void flush();
    },
  };
}

/** Convert internal spans to an OTLP/JSON traces payload for an OpenTelemetry collector. */
export function toOtlpTraces(spans: readonly TelemetrySpan[], serviceName = "module-ai"): unknown {
  const attr = (value: string | number | boolean) =>
    typeof value === "string" ? { stringValue: value } : typeof value === "number" ? { intValue: String(Math.trunc(value)) } : { boolValue: value };
  const attrs = (rec: SpanAttributes) => Object.entries(rec).map(([key, value]) => ({ key, value: attr(value) }));
  return {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: serviceName } }] },
        scopeSpans: [
          {
            scope: { name: "@hakeee/module-ai" },
            spans: spans.map((s) => ({
              traceId: s.traceId,
              spanId: s.spanId,
              ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
              name: s.name,
              startTimeUnixNano: String(s.startTimeUnixMs * 1_000_000),
              endTimeUnixNano: String((s.endTimeUnixMs ?? s.startTimeUnixMs) * 1_000_000),
              attributes: attrs(s.attributes),
              events: s.events.map((e) => ({ name: e.name, timeUnixNano: String(e.timeUnixMs * 1_000_000), attributes: attrs(e.attributes) })),
              status: { code: s.status === "ok" ? 1 : s.status === "error" ? 2 : 0 },
            })),
          },
        ],
      },
    ],
  };
}
