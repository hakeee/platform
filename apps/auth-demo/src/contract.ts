import { defineContract } from "@hakeee/module-host";
import { z } from "zod";

/** The auth demo's own pages (staff side). The portal and client login are separate routes in main.tsx. */
export const appContract = defineContract({
  id: "auth-demo",
  version: 1,
  pages: {
    tour: { path: "/", params: z.object({}) },
    clients: { path: "/clients", params: z.object({}) },
    timers: { path: "/timers", params: z.object({}) },
    security: { path: "/security", params: z.object({}) },
  },
});
