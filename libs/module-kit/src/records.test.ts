import { describe, expect, it } from "vitest";
import { defineRecords, matchesQuery } from "./records.js";

type Call = { userId: number };
const projects = [
  { id: 1, name: "Jarní kurz", client: "Anna", owner: 1 },
  { id: 2, name: "Agility", client: "Karel", owner: 2 },
  { id: 3, name: "Jarní seminář", client: "Lucie", owner: 2 },
];
// User 1 sees their own projects only; user 2 sees all.
const visible = (call: Call) => projects.filter((p) => call.userId === 2 || p.owner === call.userId);
const records = defineRecords<Call>({
  project: {
    label: { en: "Project", cs: "Projekt" },
    search: (call, query) =>
      visible(call)
        .filter((p) => matchesQuery(p.name, query))
        .map((p) => ({ id: p.id, label: p.name, hint: p.client })),
    get: (call, ids) =>
      visible(call)
        .filter((p) => ids.includes(String(p.id)))
        .map((p) => ({ id: p.id, label: p.name })),
  },
  room: { label: "Room", search: () => [{ id: "hall", label: "Hall" }], get: () => [] },
});

describe("record lookups", () => {
  it("searches as the caller, accent-blind, in the caller's language", async () => {
    expect(await records.lookup({ userId: 2 }, { type: "project", query: "jarni", language: "cs" })).toEqual([
      { ref: "project:1", typeLabel: "Projekt", label: "Jarní kurz", hint: "Anna" },
      { ref: "project:3", typeLabel: "Projekt", label: "Jarní seminář", hint: "Lucie" },
    ]);
    expect((await records.lookup({ userId: 1 }, { type: "project", query: "jarni" })).map((r) => r.ref)).toEqual(["project:1"]);
    expect((await records.lookup({ userId: 2 }, { query: "", limit: 4 })).map((r) => r.ref)).toEqual(["project:1", "project:2", "project:3", "room:hall"]);
  });

  it("labels refs of its own types the caller may see, and ignores the rest", async () => {
    expect(await records.lookup({ userId: 1 }, { refs: ["project:1", "project:2", "client:4"] })).toEqual([
      { ref: "project:1", typeLabel: "Project", label: "Jarní kurz" },
    ]);
    expect(records.types).toEqual(["project", "room"]);
  });
});
