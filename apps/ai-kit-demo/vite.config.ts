import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The browser talks to `llama serve` through this proxy (same origin), so
// there is no CORS to configure and the page works from another machine
// on the LAN too. LLAMA_URL points it at a server elsewhere.
const llamaUrl = process.env.LLAMA_URL ?? "http://127.0.0.1:9931";
// The "brain": any OpenAI-compatible chat server with tool calling, e.g.
// colibri serving Qwen3.6-35B-A3B, Ollama (http://127.0.0.1:11434) or a
// llama.cpp server. The assistant can use it instead of Omni for thinking.
const brainUrl = process.env.BRAIN_URL ?? "http://127.0.0.1:8000";

export default defineConfig({
  server: {
    // PORT under devhost (`devhost -n ai-demo -- pnpm ai-demo`); 5175 otherwise (Ebba uses 5173, hodypes 5174).
    port: Number(process.env.PORT ?? process.env.WEB_PORT) || 5175,
    strictPort: true,
    proxy: {
      "/llama": {
        target: llamaUrl,
        ws: true,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/llama/, ""),
      },
      "/brain": {
        target: brainUrl,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/brain/, ""),
      },
    },
  },
  plugins: [react(), tailwindcss()],
});
