import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = import.meta.dirname;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    lib: {
      // `auth` and `access` are ready-made platform screens, `query` what needs
      // react-query; they're separate entries so apps using only the
      // components never load the platform or react-query.
      entry: {
        index: resolve(root, "src/index.ts"),
        auth: resolve(root, "src/auth/index.ts"),
        access: resolve(root, "src/access/index.ts"),
        query: resolve(root, "src/query.ts"),
      },
      formats: ["es"],
      fileName: (_format, name) => `${name}.js`,
      cssFileName: "style",
    },
    rollupOptions: {
      // The app provides these, one copy each: React contexts (react-query,
      // module-host's host, vault-service's client) only work if the screens
      // and the app share the same module instance.
      // TanStack Table must stay an import (it's a dependency, installed next
      // to ui): its store uses React's CommonJS use-sync-external-store shim,
      // which only the app's bundler can turn into ES modules.
      // The other dependencies (Radix, lucide, the QR code…) stay imports too: they're installed next to ui, and the
      // app's bundler then keeps only what its pages use.
      external: (id) => !id.startsWith(".") && !id.startsWith("/") && !id.startsWith("\0") && !/^[A-Za-z]:/.test(id),
      // One file per source file, so an app's bundler can leave out what a page doesn't use: the public booking page
      // needs a button and an alert, not the BlockEditor or the DataTable.
      output: { preserveModules: true, preserveModulesRoot: "src" },
    },
    // index.ts's own `import "./styles.css"` is what Tailwind's plugin
    // scans (and everything it transitively pulls in, i.e. every
    // component) - Vite extracts that into one dist/style.css here
    // rather than inlining it into the JS, since cssCodeSplit is off.
    cssCodeSplit: false,
  },
});
