import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// PORT (devhost gives one) moves the web server; the API takes the port after it.
const webPort = Number(process.env.PORT ?? 5190);
const api = `http://localhost:${process.env.DEMO_API_PORT ?? (process.env.PORT ? webPort + 1 : 5180)}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Modules and module-host straight from their source, like the tests.
  resolve: { conditions: ["development"] },
  server: {
    port: webPort,
    strictPort: true,
    proxy: {
      "/m/": { target: api, ws: true },
      "/p/": api,
      "/demo-api": { target: api, rewrite: (path) => path.replace(/^\/demo-api/, "/demo") },
    },
  },
});
