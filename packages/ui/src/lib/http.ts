/**
 * JSON over fetch, with errors as RFC 7807 problem details (what ASP.NET's
 * `Results.Problem` / `ValidationProblem` send). No React.
 */

export interface ProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  instance?: string;
  [extension: string]: unknown;
}

/** One validation error: where (a field name or JSON path) and what. */
export interface ProblemFieldError {
  path: string;
  message: string;
}

/** A non-2xx response. `message` is the problem's title (or the status line). */
export class ProblemError extends Error {
  readonly status: number;
  readonly problem: ProblemDetails;
  /** From an `errors` extension: either `[{path, message}]` or ASP.NET's `{field: [messages]}`. */
  readonly fieldErrors: ProblemFieldError[];

  constructor(status: number, problem: ProblemDetails, fallback = `HTTP ${status}`) {
    super(problem.title || problem.detail || fallback);
    this.name = "ProblemError";
    this.status = status;
    this.problem = problem;
    this.fieldErrors = readFieldErrors(problem.errors);
  }
}

export interface FetchJsonOptions extends Omit<RequestInit, "body"> {
  /** Sent as JSON, with `Content-Type: application/json`. */
  json?: unknown;
  /** Sent as is (a string body, e.g. a file the user picked). */
  body?: BodyInit | null;
}

/**
 * `fetch` that sends and expects JSON. Resolves with the parsed body (`undefined`
 * for 204 or an empty body); rejects with a {@link ProblemError} for non-2xx.
 */
export async function fetchJson<T>(url: string, options: FetchJsonOptions = {}): Promise<T> {
  const { json, headers, ...rest } = options;
  const init: RequestInit = { ...rest, headers: { Accept: "application/json, application/problem+json", ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...headers } };
  if (json !== undefined) init.body = JSON.stringify(json);
  const response = await fetch(url, init);
  const text = response.status === 204 ? "" : await response.text();
  const parsed = text ? tryParse(text) : undefined;
  if (!response.ok) {
    const problem: ProblemDetails = isObject(parsed) ? (parsed as ProblemDetails) : { title: text || undefined };
    throw new ProblemError(response.status, { status: response.status, ...problem }, `${response.status} ${response.statusText}`.trim());
  }
  return (parsed ?? (text || undefined)) as T;
}

function readFieldErrors(errors: unknown): ProblemFieldError[] {
  if (Array.isArray(errors))
    return errors
      .filter(isObject)
      .map((e) => ({ path: String(e.path ?? e.field ?? ""), message: String(e.message ?? "") }))
      .filter((e) => e.message);
  if (isObject(errors))
    return Object.entries(errors).flatMap(([path, messages]) =>
      (Array.isArray(messages) ? messages : [messages]).map((m) => ({ path, message: String(m) })),
    );
  return [];
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
