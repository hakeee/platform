import { describe, expect, it } from "vitest";
import { defaultOrgOf, json, parseRef, refOf, resolveOptions } from "./index.js";

describe("module kit", () => {
  it("scopes by org, parses refs and JSON defensively", () => {
    expect(defaultOrgOf({ userId: 1, sessionId: "s" })).toBe(0);
    expect(defaultOrgOf({ userId: 1, sessionId: "s", orgId: 3 })).toBe(3);
    expect(resolveOptions({}).orgOf({ userId: 1, sessionId: "s", orgId: 5 })).toBe(5);
    expect(parseRef(refOf("client", 4))).toEqual({ type: "client", id: "4" });
    expect(parseRef("planning:12:2026-11-30")).toEqual({ type: "planning", id: "12:2026-11-30" });
    expect(parseRef("nope")).toBeNull();
    expect(json("[1", [])).toEqual([]);
  });
});

describe("knowledge ranking", () => {
  it("finds passages across accents and word forms, titles first", async () => {
    const { rankPassages, terms } = await import("./knowledge.js");
    expect(terms("Přivolání psa na dlouhé šňůře")).toEqual(["privo", "psa", "dlouh", "snure"]);
    const passages = [
      { title: "Přivolání", heading: null, text: "Začněte v klidném prostředí, odměňte každý návrat." },
      { title: "Chůze na volném vodítku", heading: "Přivolání při chůzi", text: "Zastavte se, když pes táhne." },
      { title: "Ceník", heading: null, text: "Lekce stojí 450 Kč." },
    ];
    const ranked = rankPassages("jak naučit přivolávání", passages);
    expect(ranked.map((p) => p.title)).toEqual(["Přivolání", "Chůze na volném vodítku"]);
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
    expect(rankPassages("zcela jiné téma", passages)).toEqual([]);
  });
});
