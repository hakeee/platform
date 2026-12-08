import { defineServerModule } from "@hakeee/module-host/server";
import { defineRecords, matchesQuery } from "@hakeee/module-kit/records";
import { CLIENTS, clientsContract } from "../src/clients.js";

/** Clients by name or dog, for pickers (rules) and labels. */
const records = defineRecords({
  client: {
    label: { en: "Client", cs: "Klient" },
    search: (_call, query, limit) =>
      CLIENTS.filter((c) => matchesQuery(`${c.name} ${c.dog}`, query))
        .slice(0, limit)
        .map((c) => ({ id: c.id, label: c.name, hint: c.dog })),
    get: (_call, ids) => CLIENTS.filter((c) => ids.includes(String(c.id))).map((c) => ({ id: c.id, label: c.name, hint: c.dog })),
  },
});

/** What the demo's clients tell an AI conversation: name, dog, course and goals. Never the email address. */
export const clientsServer = defineServerModule({
  contract: clientsContract,
  implement: () => ({
    queries: {
      lookup: records.lookup,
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
