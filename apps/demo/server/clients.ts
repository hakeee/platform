import { defineServerModule } from "@hakeee/module-host/server";
import { CLIENTS, clientsContract } from "../src/clients.js";

/** What the demo's clients tell an AI conversation: name, dog, course and goals. Never the email address. */
export const clientsServer = defineServerModule({
  contract: clientsContract,
  implement: () => ({
    queries: {
      context: (_call, { refs, query, language, limit = 10 }) => {
        const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
        const found = refs
          ? CLIENTS.filter((c) => refs.includes(`client:${c.id}`))
          : CLIENTS.filter((c) => fold(`${c.name} ${c.dog}`).includes(fold(query ?? "")));
        return found.slice(0, limit).map((c) => ({
          ref: `client:${c.id}`,
          title: `${language === "cs" ? "Klient" : "Client"} ${c.name}`,
          facts: { dog: c.dog, breed: c.breed, course: c.course, clientSince: c.since },
          text: `Goals: ${c.goals}`,
          link: { module: "demo", page: "client", params: { id: c.id } },
        }));
      },
    },
  }),
});
