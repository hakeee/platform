import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = `http://localhost:${process.env.DEMO_API_PORT ?? 5180}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Modules and module-host straight from their source, like the tests.
  resolve: { conditions: ["development"] },
  server: {
    port: 5190,
    strictPort: true,
    proxy: {
      "/m/": { target: api, ws: true },
      "/p/": api,
      "/demo-api": { target: api, rewrite: (path) => path.replace(/^\/demo-api/, "/demo") },
    },
  },
});
