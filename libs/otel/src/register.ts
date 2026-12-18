/**
 * Starts OpenTelemetry for a Node app before the app loads:
 *
 *   node --import @hakeee/otel/register server/main.ts
 *   tsx --import @hakeee/otel/register server/main.ts
 *
 * It does nothing unless an OTLP endpoint is set (`OTEL_EXPORTER_OTLP_ENDPOINT`, which
 * devhost sets for every dev server), so it can stay in an app's start script.
 * Everything else comes from the standard `OTEL_*` variables or `OTEL_CONFIG_FILE`.
 *
 * Instrumented: incoming and outgoing HTTP, Fastify's routes and hooks (`@fastify/otel`),
 * fetch (undici: model servers, other processes), pino (trace ids in log lines, and the
 * lines themselves as OTLP logs) and `console.*` (the same, through the console bridge), and
 * Node's runtime (event loop, heap, GC). module-host
 * adds its own spans and metrics through the API (DESIGN.md "Telemetry").
 */
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { join } from "node:path";
import { configFrom, serviceNameFrom } from "./config.js";
import { installConsoleBridge } from "./console.js";

const config = configFrom(process.env);

if (config.enabled) {
  for (const [name, value] of Object.entries(config.defaults)) process.env[name] = value;
  const serviceName = serviceNameFrom(process.env, packageName());
  if (serviceName) process.env.OTEL_SERVICE_NAME = serviceName;

  // ESM apps need the loader hook before anything they import is evaluated. Only the modules
  // the instrumentations below patch are wrapped: wrapping everything warns once per module
  // it can't parse (every .ts source under tsx), and those warnings read as errors in logs.
  register("@opentelemetry/instrumentation/hook.mjs", import.meta.url, {
    data: { include: ["fastify", "undici", "pino", "http", "https", "node:http", "node:https"] },
  });

  const [
    { NodeSDK },
    { HttpInstrumentation },
    { UndiciInstrumentation },
    { PinoInstrumentation },
    { RuntimeNodeInstrumentation },
    { FastifyOtelInstrumentation },
    { AlwaysOnSampler, ParentBasedSampler },
    { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator },
    { StateBaggagePropagator, StateSampler },
  ] = await Promise.all([
    import("@opentelemetry/sdk-node"),
    import("@opentelemetry/instrumentation-http"),
    import("@opentelemetry/instrumentation-undici"),
    import("@opentelemetry/instrumentation-pino"),
    import("@opentelemetry/instrumentation-runtime-node"),
    import("@fastify/otel"),
    import("@opentelemetry/sdk-trace"),
    import("@opentelemetry/core"),
    import("./state.js"),
  ]);

  const sdk = new NodeSDK({
    // Every span carries the app's state (state.ts): this process's own, and what its callers sent
    // as baggage. A sampler adds it; span processors given here would replace the exporters
    // NodeSDK builds from OTEL_* variables.
    sampler: new StateSampler(new ParentBasedSampler({ root: new AlwaysOnSampler() })),
    // Trace context both ways; baggage taken in only as app state, and this process's own state
    // sent on only when the app says (OTEL_HAKEEE_PROPAGATE_STATE=true): its calls mostly go to
    // other parties.
    textMapPropagator: new CompositePropagator({
      propagators: [
        new W3CTraceContextPropagator(),
        new StateBaggagePropagator({ propagate: process.env.OTEL_HAKEEE_PROPAGATE_STATE === "true" }, new W3CBaggagePropagator()),
      ],
    }),
    instrumentations: [
      new HttpInstrumentation({
        // Live updates and the Collector's own endpoint would otherwise be spans forever.
        ignoreIncomingRequestHook: (request) => /\/_live\b/.test(request.url ?? ""),
        ignoreOutgoingRequestHook: (options) => String(options.port ?? "") === "4318",
      }),
      new UndiciInstrumentation(),
      new PinoInstrumentation(),
      new RuntimeNodeInstrumentation(),
      // Routes only: module-host gives each operation its own span, so a span per hook and
      // handler would triple every request.
      new FastifyOtelInstrumentation({ registerOnInitialization: true, instrumentHooks: false, instrumentHandler: false }),
    ],
  });
  sdk.start();
  // console.* lines become log records on the active span (see console.ts).
  installConsoleBridge();

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void sdk.shutdown().catch(() => undefined);
  };
  process.once("SIGTERM", stop);
  process.once("beforeExit", stop);
}

/** The app's own package name, from the package.json in the working directory. */
function packageName(): string | undefined {
  try {
    return (JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { name?: string }).name;
  } catch {
    return undefined;
  }
}
