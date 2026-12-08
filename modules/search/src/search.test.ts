import { defineContract, OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { defineRecords, lookupQuery, matchesQuery } from "@hakeee/module-kit/records";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { searchContract } from "./contract.js";
import { createSearchServer, rank } from "./server.js";

// Two record sources (clients only for user 1), and one that's broken.
const askedAs: Caller[] = [];
const clientsContract = defineContract({ id: "clients", version: 1, queries: { lookup: lookupQuery } });
const CLIENTS = ["Anna Malá", "Jana Annová", "Petr Novák"];
const clients = defineServerModule({
  contract: clientsContract,
  implement: () => {
    const records = defineRecords<Caller>({
      client: {
        label: { en: "Client", cs: "Klient" },
        search: (call, query, limit) => {
          askedAs.push(call);
          return call.userId === 1
            ? CLIENTS.map((label, i) => ({ id: i + 1, label }))
                .filter((c) => matchesQuery(c.label, query))
                .slice(0, limit)
            : [];
        },
        get: () => [],
      },
    });
    return { queries: { lookup: records.lookup } };
  },
});
const projectsContract = defineContract({ id: "projects", version: 1, queries: { lookup: lookupQuery } });
const projects = defineServerModule({
  contract: projectsContract,
  implement: () => ({
    queries: {
      lookup: (_call, { query }) => (matchesQuery("Annual seminar", query ?? "") ? [{ ref: "project:7", typeLabel: "Project", label: "Annual seminar" }] : []),
    },
  }),
});
const brokenContract = defineContract({ id: "broken", version: 1, queries: { lookup: lookupQuery } });
const broken = defineServerModule({
  contract: brokenContract,
  implement: () => ({
    queries: {
      lookup: () => {
        throw new OperationError(500, "down");
      },
    },
  }),
});

function setup() {
  askedAs.length = 0;
  const t = createTestHost([clients, projects, broken, createSearchServer({ lookup: [clientsContract, projectsContract, brokenContract] })]);
  return { ...t, search: t.host.client(searchContract) };
}

describe("search", () => {
  it("asks every source as the caller, leaves out the broken one, and ranks names starting with the query first", async () => {
    const { search, as } = setup();
    const results = await search.queries.search(as(1, 1), { query: "ann", language: "cs" });
    expect(results.map((r) => [r.ref, r.label, r.typeLabel, r.source])).toEqual([
      ["client:1", "Anna Malá", "Klient", "clients"],
      ["project:7", "Annual seminar", "Project", "projects"],
      ["client:2", "Jana Annová", "Klient", "clients"],
    ]);
    expect(askedAs).toEqual([{ userId: 1, sessionId: expect.any(String), orgId: 1 }]);
    // Someone who can't see the clients doesn't find them.
    expect((await search.queries.search(as(2, 1), { query: "ann" })).map((r) => r.ref)).toEqual(["project:7"]);
    expect((await search.queries.search(as(1, 1), { query: "a", limit: 1 })).length).toBe(1);
  });

  it("ranks by where the query falls in the name, ignoring accents and case", () => {
    expect(rank("Anna Malá", "ann")).toBe(0);
    expect(rank("Jana Annová", "ann")).toBe(1);
    expect(rank("Hannah", "ann")).toBe(2);
    expect(rank("Malá", "mala")).toBe(0);
    expect(rank("Xyz", "ann")).toBe(3);
  });

  it("refuses a source without a lookup", () => {
    const plain = defineContract({ id: "plain", version: 1 });
    expect(() => createSearchServer({ lookup: [plain] })).toThrow(/no lookup query/);
  });
});
