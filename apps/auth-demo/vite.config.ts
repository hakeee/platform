import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// PORT (devhost gives one) moves the web server; the APIs take the ports after it.
const webPort = Number(process.env.PORT ?? 5191);
const staffApi = `http://localhost:${process.env.AUTH_DEMO_STAFF_PORT ?? (process.env.PORT ? webPort + 1 : 5181)}`;
const clientApi = `http://localhost:${process.env.AUTH_DEMO_CLIENT_PORT ?? (process.env.PORT ? webPort + 2 : 5182)}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Modules and module-host straight from their source, like the tests.
  resolve: { conditions: ["development"] },
  server: {
    port: webPort,
    strictPort: true,
    proxy: {
      // Staff realm (vault-service #1 + module-host): API, vault, demo routes, live socket.
      "/m/": { target: staffApi, ws: true },
      "/auth/": staffApi,
      "/vault/": staffApi,
      "/demo/": staffApi,
      // Client realm (vault-service #2 + the portal's client routes). The realm
      // mounts its auth routes at /auth on its own app; the prefix strip here is
      // what lets the browser treat it as a separate realm on this origin.
      "/client-auth/": { target: clientApi, rewrite: (path) => path.replace(/^\/client-auth/, "/auth") },
      "/portal/": clientApi,
    },
  },
});
