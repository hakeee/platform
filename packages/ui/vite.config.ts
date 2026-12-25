import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = import.meta.dirname;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    lib: {
      // `auth` and `access` are ready-made platform screens; they're separate
      // entries so apps using only the components never load the platform.
      entry: {
        index: resolve(root, "src/index.ts"),
        auth: resolve(root, "src/auth/index.ts"),
        access: resolve(root, "src/access/index.ts"),
      },
      formats: ["es"],
      fileName: (_format, name) => `${name}.js`,
      cssFileName: "style",
    },
    rollupOptions: {
      // The app provides these, one copy each: React contexts (react-query,
      // module-host's host, vault-service's client) only work if the screens
      // and the app share the same module instance.
      // TanStack Table stays an import (it's a dependency, installed next to
      // ui): its store uses React's CommonJS use-sync-external-store shim,
      // which only the app's bundler can turn into ES modules.
      external: (id) =>
        ["react", "react-dom", "react/jsx-runtime", "@tanstack/react-query"].includes(id) ||
        id.startsWith("@tanstack/react-table") ||
        id.startsWith("@hakeee/i18n") ||
        id.startsWith("@hakeee/module-host") ||
        id.startsWith("@hakeee/vault-service-react"),
    },
    // index.ts's own `import "./styles.css"` is what Tailwind's plugin
    // scans (and everything it transitively pulls in, i.e. every
    // component) - Vite extracts that into one dist/style.css here
    // rather than inlining it into the JS, since cssCodeSplit is off.
    cssCodeSplit: false,
  },
});
