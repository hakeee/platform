/**
 * The way in for browser telemetry: a Fastify plugin the app mounts on its own API,
 * behind its own login, that forwards the browser's spans to the Collector.
 *
 *   await app.register(otelRelay({ allow: (request) => Boolean(requireCaller(request)) }), { prefix: "/m/_otel" });
 *
 * - `GET /config` tells `@hakeee/otel/web` whether telemetry is on (an OTLP endpoint is set).
 * - `POST /v1/traces` takes OTLP/JSON from a signed-in browser, at most `maxBytes` and
 *   `perMinute` requests per caller, cleans it and forwards it. Always 202 once accepted:
 *   a Collector that's down is the server's business, not a reason for browsers to retry.
 *
 * The browser can't say who it is: the relay sets the resource's service name and the
 * server's own resource attributes (`OTEL_RESOURCE_ATTRIBUTES`: namespace, devhost name,
 * branch, environment), keeps only browser-ish ones from the page, cuts long strings, and
 * drops attributes that look like credentials.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";

export interface RelayOptions {
  /** Whether this request may send telemetry: the app's login check. */
  allow(request: FastifyRequest): boolean | Promise<boolean>;
  /** Where spans go; default from OTEL_EXPORTER_OTLP_TRACES_ENDPOINT or OTEL_EXPORTER_OTLP_ENDPOINT. */
  endpoint?: string | undefined;
  /** The browser's service name; default `<OTEL_SERVICE_NAME>-web`, or `web`. */
  serviceName?: string;
  /** Largest body accepted (default 512 KiB). */
  maxBytes?: number;
  /** Requests a minute per caller (default 60). */
  perMinute?: number;
  /** Rate-limit key; default the client's IP. */
  keyOf?(request: FastifyRequest): string;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
}

type AnyValue = { stringValue?: string; boolValue?: boolean; intValue?: number | string; doubleValue?: number; arrayValue?: unknown; kvlistValue?: unknown };
type KeyValue = { key: string; value?: AnyValue };

const MAX_STRING = 2048;
const MAX_ATTRIBUTES = 64;
const MAX_SPANS = 1000;
const SECRET_KEY = /(authorization|cookie|password|passwd|secret|token|api[_-]?key|session)/i;
/** Resource attributes a page may set for itself; everything else comes from the server. */
const BROWSER_RESOURCE = /^(browser\.|user_agent\.|telemetry\.sdk\.|os\.|device\.)/;

/** `a=1,b=x%2Cy` → attributes, as the SDK reads OTEL_RESOURCE_ATTRIBUTES. */
export function parseResourceAttributes(text: string | undefined): KeyValue[] {
  if (!text) return [];
  return text
    .split(",")
    .map((pair) => pair.split("="))
    .filter((parts) => parts.length === 2 && parts[0]!.trim())
    .map(([key, value]) => ({ key: key!.trim(), value: { stringValue: decodeURIComponent(value!.trim()) } }));
}

function cleanAttributes(list: unknown): KeyValue[] {
  if (!Array.isArray(list)) return [];
  const out: KeyValue[] = [];
  for (const item of list as KeyValue[]) {
    if (out.length >= MAX_ATTRIBUTES) break;
    if (!item || typeof item.key !== "string") continue;
    const value = item.value ?? {};
    // A key that sounds like a credential is dropped, unless its value is a yes or no: that can't be one
    // (`app.session.logged_in`, the tab's state).
    if (SECRET_KEY.test(item.key) && typeof value.boolValue !== "boolean") continue;
    if (typeof value.stringValue === "string") out.push({ key: item.key, value: { stringValue: value.stringValue.slice(0, MAX_STRING) } });
    else if (typeof value.boolValue === "boolean") out.push({ key: item.key, value: { boolValue: value.boolValue } });
    else if (value.intValue !== undefined && /^-?\d+$/.test(String(value.intValue))) out.push({ key: item.key, value: { intValue: value.intValue } });
    else if (typeof value.doubleValue === "number") out.push({ key: item.key, value: { doubleValue: value.doubleValue } });
    // Arrays and maps are dropped: nothing the platform's browser spans send needs them.
  }
  return out;
}

/** The cleaned request to forward, or undefined when it isn't OTLP/JSON traces. */
export function cleanTraces(body: unknown, resource: KeyValue[]): { resourceSpans: unknown[] } | undefined {
  const resourceSpans = (body as { resourceSpans?: unknown })?.resourceSpans;
  if (!Array.isArray(resourceSpans)) return undefined;
  let budget = MAX_SPANS;
  const out = [];
  for (const rs of resourceSpans as { resource?: { attributes?: unknown }; scopeSpans?: unknown }[]) {
    const own = cleanAttributes(rs?.resource?.attributes).filter((a) => BROWSER_RESOURCE.test(a.key));
    const scopeSpans = [];
    for (const ss of Array.isArray(rs?.scopeSpans) ? (rs.scopeSpans as { scope?: { name?: unknown; version?: unknown }; spans?: unknown }[]) : []) {
      const spans = [];
      for (const span of Array.isArray(ss?.spans) ? (ss.spans as Record<string, unknown>[]) : []) {
        if (budget-- <= 0) break;
        if (typeof span.traceId !== "string" || typeof span.spanId !== "string" || typeof span.name !== "string") continue;
        spans.push({
          traceId: span.traceId,
          spanId: span.spanId,
          ...(typeof span.parentSpanId === "string" ? { parentSpanId: span.parentSpanId } : {}),
          name: span.name.slice(0, 256),
          kind: typeof span.kind === "number" ? span.kind : 1,
          startTimeUnixNano: String(span.startTimeUnixNano ?? "0"),
          endTimeUnixNano: String(span.endTimeUnixNano ?? "0"),
          attributes: cleanAttributes(span.attributes),
          ...(span.status && typeof span.status === "object"
            ? {
                status: {
                  code: Number((span.status as { code?: unknown }).code ?? 0),
                  message: String((span.status as { message?: unknown }).message ?? "").slice(0, 256),
                },
              }
            : {}),
        });
      }
      if (spans.length) {
        scopeSpans.push({ scope: { name: String(ss?.scope?.name ?? "browser").slice(0, 128), version: String(ss?.scope?.version ?? "").slice(0, 64) }, spans });
      }
    }
    if (scopeSpans.length) out.push({ resource: { attributes: [...resource, ...own] }, scopeSpans });
  }
  return { resourceSpans: out };
}

export function otelRelay(options: RelayOptions): FastifyPluginAsync {
  const env = options.env ?? process.env;
  const endpoint =
    options.endpoint ??
    env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ??
    (env.OTEL_EXPORTER_OTLP_ENDPOINT ? `${env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/, "")}/v1/traces` : undefined);
  const serviceName = options.serviceName ?? (env.OTEL_SERVICE_NAME ? `${env.OTEL_SERVICE_NAME}-web` : "web");
  // The server's own identity first, then the name: a page can't replace either.
  const resource: KeyValue[] = [
    ...parseResourceAttributes(env.OTEL_RESOURCE_ATTRIBUTES).filter((a) => a.key !== "service.name"),
    { key: "service.name", value: { stringValue: serviceName } },
  ];
  const maxBytes = options.maxBytes ?? 512 * 1024;
  const perMinute = options.perMinute ?? 60;
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const windows = new Map<string, { start: number; count: number }>();

  return async (app) => {
    app.get("/config", async () => ({ enabled: Boolean(endpoint), serviceName }));

    app.post("/v1/traces", { bodyLimit: maxBytes }, async (request, reply) => {
      if (!(await options.allow(request))) return reply.code(401).send({ error: "login required" });
      if (!endpoint) return reply.code(204).send();
      const key = options.keyOf?.(request) ?? request.ip;
      const now = Date.now();
      const window = windows.get(key);
      if (!window || now - window.start > 60_000) windows.set(key, { start: now, count: 1 });
      else if (++window.count > perMinute) return reply.code(429).send({ error: "too many" });
      if (windows.size > 10_000) windows.clear();

      const cleaned = cleanTraces(request.body, resource);
      if (!cleaned) return reply.code(400).send({ error: "expected OTLP/JSON traces" });
      if (cleaned.resourceSpans.length) {
        void doFetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cleaned) }).catch(() => undefined);
      }
      return reply.code(202).send({});
    });
  };
}
