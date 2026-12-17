/**
 * What `register` decides from the environment, kept pure so it can be tested
 * without starting an SDK.
 */

export interface TelemetryConfig {
  /** Whether to start at all: an OTLP endpoint is set and OTEL_SDK_DISABLED isn't. */
  enabled: boolean;
  /** Why not, when disabled, for the one log line. */
  reason?: string;
  /** Defaults to fill in the environment before the SDK reads it (never overriding the app's own). */
  defaults: Record<string, string>;
}

const ENDPOINTS = [
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT",
  "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT",
];

export function configFrom(env: Record<string, string | undefined>): TelemetryConfig {
  if (env.OTEL_SDK_DISABLED === "true") return { enabled: false, reason: "OTEL_SDK_DISABLED=true", defaults: {} };
  if (!ENDPOINTS.some((name) => env[name]) && !env.OTEL_CONFIG_FILE) {
    return { enabled: false, reason: "no OTEL_EXPORTER_OTLP_ENDPOINT", defaults: {} };
  }
  const defaults: Record<string, string> = {};
  const fill = (name: string, value: string) => {
    if (!env[name]) defaults[name] = value;
  };
  // All three signals over OTLP/HTTP with protobuf, what the Collector takes on 4318.
  fill("OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf");
  fill("OTEL_TRACES_EXPORTER", "otlp");
  fill("OTEL_METRICS_EXPORTER", "otlp");
  fill("OTEL_LOGS_EXPORTER", "otlp");
  // Runtime and operation metrics every 15 s rather than the SDK's 60 s: dev servers come and go.
  fill("OTEL_METRIC_EXPORT_INTERVAL", "15000");
  // The OS and process detectors add the command line, which can hold secrets passed as flags.
  fill("OTEL_NODE_RESOURCE_DETECTORS", "env,host,os");
  return { enabled: true, defaults };
}

/**
 * The service name to use when the app didn't set one: its package name without the
 * scope (`@hakeee/demo` → `demo`), except that a package called `app` is its scope's
 * (`@hodnypes/app` → `hodnypes`), or undefined to leave the SDK's own default.
 */
export function serviceNameFrom(env: Record<string, string | undefined>, packageName: string | undefined): string | undefined {
  if (env.OTEL_SERVICE_NAME) return undefined;
  if (/(^|,)\s*service\.name=/.test(env.OTEL_RESOURCE_ATTRIBUTES ?? "")) return undefined;
  if (!packageName) return undefined;
  const scoped = /^@([^/]+)\/(.+)$/.exec(packageName);
  if (!scoped) return packageName;
  return scoped[2] === "app" ? scoped[1] : scoped[2];
}
