// A run for src/vitest.test.ts: one file passing, failing, slow and flaky, reported by the OTel reporter.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["*.check.ts"],
    reporters: ["dot", [fileURLToPath(new URL("../../src/vitest.ts", import.meta.url)), { slowMs: 100 }]],
  },
});
