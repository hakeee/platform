/**
 * Browser spans for the web host's calls, through `@opentelemetry/api` only: nothing
 * happens until the app starts a web SDK (`@hakeee/otel/web`). Each call is a client span
 * named like the server's (`<contract>.<op>`, or `<METHOD> <path>` for module routes), and
 * carries `traceparent`, so the server's spans continue the same trace.
 *
 * As on the server, only names go in: the operation, the page it was called from (its
 * contract and name, not its href, which can hold ids) and the response status.
 */
import { context, propagation, SpanKind, SpanStatusCode, trace, type Attributes } from "@opentelemetry/api";

const SCOPE = "@hakeee/module-host/web";

export interface WebCallInfo {
  /** Span name: `<contract>.<op>` or `<METHOD> <path>`. */
  name: string;
  attributes: Attributes;
}

/** The current page as `<contract>.<page>`, for `hakeee.page`; undefined outside any page. */
export type PageOf = () => string | undefined;

/**
 * Runs one request inside its client span. `send` gets the headers to add (`traceparent`
 * when a propagator is set) and returns the response; network failures are recorded and
 * rethrown, statuses of 500 and up mark the span failed.
 */
export async function inWebCall(info: WebCallInfo, pageOf: PageOf, send: (headers: Record<string, string>) => Promise<Response>): Promise<Response> {
  const tracer = trace.getTracer(SCOPE);
  const page = pageOf();
  const span = tracer.startSpan(info.name, { kind: SpanKind.CLIENT, attributes: { ...info.attributes, ...(page ? { "hakeee.page": page } : {}) } });
  const headers: Record<string, string> = {};
  propagation.inject(trace.setSpan(context.active(), span), headers);
  try {
    const response = await send(headers);
    span.setAttribute("http.response.status_code", response.status);
    if (response.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR, message: String(response.status) });
    return response;
  } catch (error) {
    const type = error instanceof Error ? error.name : typeof error;
    span.setAttribute("error.type", type);
    span.setStatus({ code: SpanStatusCode.ERROR, message: type });
    throw error;
  } finally {
    span.end();
  }
}

/** `/files/upload?ref=client:4` → `/files/upload`: the query can hold ids and names. */
export function routeOf(path: string): string {
  return path.split(/[?#]/)[0]!;
}
