/**
 * A small ClickHouse HTTP client: one POST per query, parameters as `param_<name>`, results as
 * JSON. Meant for a read-only user (the Collector writes; this module only reads).
 */
import { OperationError } from "@hakeee/module-host";
import type { Compiled } from "./query.js";

export interface ClickHouseOptions {
  /** e.g. `http://127.0.0.1:8123` */
  url: string;
  user: string;
  password: string;
  database?: string;
  /** Per query; ClickHouse stops at the same limit (default 10 s). */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface ClickHouse {
  rows<T>(query: Compiled): Promise<T[]>;
}

export function createClickHouse(options: ClickHouseOptions): ClickHouse {
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = options.timeoutMs ?? 10_000;
  return {
    async rows<T>({ sql, params }: Compiled): Promise<T[]> {
      const search = new URLSearchParams({
        database: options.database ?? "otel",
        default_format: "JSON",
        max_execution_time: String(Math.ceil(timeoutMs / 1000)),
        // Numbers as numbers, not quoted strings.
        output_format_json_quote_64bit_integers: "0",
        output_format_json_quote_64bit_floats: "0",
      });
      for (const [name, value] of Object.entries(params)) search.set(`param_${name}`, String(value));
      let response: Response;
      try {
        response = await doFetch(`${options.url.replace(/\/$/, "")}/?${search}`, {
          method: "POST",
          headers: { "X-ClickHouse-User": options.user, "X-ClickHouse-Key": options.password, "content-type": "text/plain" },
          body: sql,
          signal: AbortSignal.timeout(timeoutMs + 2000),
        });
      } catch (error) {
        throw new OperationError(503, `the telemetry store isn't reachable (${error instanceof Error ? error.name : "error"})`);
      }
      if (response.status === 401 || response.status === 403)
        // Not the caller's doing, and the store's words name its users: say what to check, not what it said.
        throw new OperationError(503, `the telemetry store doesn't let ${options.user} read (check the user and password the app reads it with)`);
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).split("\n")[0]!.slice(0, 300);
        throw new OperationError(response.status >= 500 ? 502 : 400, `the telemetry store refused the query: ${detail}`);
      }
      return ((await response.json()) as { data: T[] }).data;
    },
  };
}
