import { describe, expect, it } from "vitest";
import { defaultOrgOf, json, mentions, parseRef, refOf, resolveOptions, termsFor } from "./index.js";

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

describe("search by meaning", () => {
  it("merges the order by words with the order by meaning", async () => {
    const { cosine, rankHybrid, embeddingText } = await import("./knowledge.js");
    expect(cosine([1, 0], [1, 0])).toBe(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
    expect(cosine([1], [1, 0])).toBe(0);
    expect(embeddingText({ title: "T", heading: null, text: "x" })).toBe("T\nx");
    const passages = [
      { title: "Price list", heading: null, text: "A lesson costs 500." },
      { title: "Přivolání", heading: null, text: "Pes přiběhne." },
      { title: "Recall games", heading: null, text: "Games for recall." },
      { title: "Timetable", heading: null, text: "Mondays." },
    ];
    // The question "recall" points like passages 1 and 2; passage 3 has no vector yet.
    const ranked = rankHybrid("recall", passages, { queryVector: [1, 0], vectors: [[0, 1], [0.9, 0.1], [0.8, 0.2], undefined] });
    // Found by words and by meaning, then by meaning alone; the rest left out.
    expect(ranked.map((p) => p.title)).toEqual(["Recall games", "Přivolání"]);
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
    expect(rankHybrid("timetable", passages, { queryVector: [1, 0], vectors: [] }).map((p) => p.title)).toEqual(["Timetable"]);
  });
});

describe("mentions", () => {
  it("finds a name in free text whatever the accents, and says where", () => {
    const terms = termsFor("Bára Nováková");
    expect(terms).toEqual(["Bára Nováková", "Bára", "Nováková"]);
    expect(mentions("Zavolat paní NOVAKOVE", terms)).toBeUndefined();
    expect(mentions("Zavolat paní Novakova kvůli lekci", terms)).toBe("Zavolat paní Novakova kvůli lekci");
    const long = `${"ž".repeat(50)} bára ${"x".repeat(50)}`;
    expect(mentions(long, terms)).toBe(`…${"ž".repeat(29)} bára ${"x".repeat(29)}…`);
    expect(mentions(null, terms)).toBeUndefined();
  });
});
