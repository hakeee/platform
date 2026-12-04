import { defineContract } from "@hakeee/module-host";
import { z } from "zod";

/** The demo app's own pages. */
export const demoContract = defineContract({
  id: "demo",
  version: 1,
  pages: {
    home: { path: "/", params: z.object({}) },
    gallery: { path: "/ui", params: z.object({}) },
    modules: { path: "/modules", params: z.object({}) },
    clients: { path: "/demo/clients", params: z.object({}) },
    client: { path: "/demo/clients/:id", params: z.object({ id: z.coerce.number().int().positive() }) },
    settings: { path: "/demo/settings", params: z.object({}) },
  },
});
