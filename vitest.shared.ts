import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// With an OTLP endpoint set (the owner's machines), every run also goes to the telemetry viewer as a trace:
// host `platform-checks`, failed and slow tests as spans (libs/otel/src/vitest.ts). Without one, vitest's own.
const otel = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;

// Linked platform packages (module-host, vault-service) export their source under
// the `development` condition; without it vitest would load their possibly stale dist/.
export default defineConfig({
  resolve: { conditions: ["development"] },
  ssr: { resolve: { conditions: ["development"], externalConditions: ["development"] } },
  test: {
    environment: "node",
    ...(otel ? { reporters: ["default", fileURLToPath(new URL("./libs/otel/src/vitest.ts", import.meta.url))] } : {}),
  },
});
