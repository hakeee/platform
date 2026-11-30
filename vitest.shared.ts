import { defineConfig } from "vitest/config";

// Linked platform packages (module-host, vault-service) export their source under
// the `development` condition; without it vitest would load their possibly stale dist/.
export default defineConfig({
  resolve: { conditions: ["development"] },
  ssr: { resolve: { conditions: ["development"], externalConditions: ["development"] } },
  test: { environment: "node" },
});
