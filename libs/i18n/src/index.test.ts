import { describe, expect, it } from "vitest";
import {
  createTranslator,
  defineCatalog,
  formatDate,
  formatMoney,
  languages,
  missingKeys,
  negotiate,
  pick,
  translatedProblem,
  untranslated,
  weekdayNames,
} from "./index.js";

const catalog = defineCatalog(
  "en",
  { hello: "Hello {name}", lessons: { one: "{count} lesson", other: "{count} lessons" }, onlyEn: "Only English" },
  {
    cs: { hello: "Dobrý den, {name}", lessons: { one: "{count} lekce", few: "{count} lekce", other: "{count} lekcí" }, onlyEn: "Jen anglicky" },
  },
);

describe("catalogs", () => {
  it("translates with placeholders and falls back to the base language and then the key", () => {
    const cs = createTranslator(catalog, "cs");
    expect(cs("hello", { name: "Jana" })).toBe("Dobrý den, Jana");
    expect(createTranslator(catalog, "sv")("hello", { name: "Eva" })).toBe("Hello Eva");
    expect(cs("nope" as never)).toBe("nope");
    expect(cs("hello")).toBe("Dobrý den, {name}");
  });

  it("picks Czech plural forms", () => {
    const cs = createTranslator(catalog, "cs");
    expect([1, 3, 5, 22].map((n) => cs.plural("lessons", n))).toEqual(["1 lekce", "3 lekce", "5 lekcí", "22 lekcí"]);
    expect(createTranslator(catalog, "en").plural("lessons", 1)).toBe("1 lesson");
  });

  it("reports missing keys", () => {
    const partial = { base: "en", languages: ["en", "cs"], messages: { en: { a: "A", b: "B" }, cs: { a: "A" } } } as const;
    expect(missingKeys(partial)).toEqual({ cs: ["b"] });
    expect(missingKeys(catalog)).toEqual({});
  });
});

describe("translated text", () => {
  it("picks the language, then fallbacks, then anything", () => {
    expect(pick({ cs: "Začátečníci", en: "Beginners" }, "en")).toBe("Beginners");
    expect(pick({ cs: "Začátečníci", en: " " }, "en", ["cs"])).toBe("Začátečníci");
    expect(pick({ cs: "Začátečníci" }, "sv")).toBe("Začátečníci");
    expect(pick(null, "cs")).toBe("");
    expect(untranslated({ cs: "x", en: "" }, ["cs", "en"])).toEqual(["en"]);
  });

  it("validates languages, length and presence", () => {
    expect(translatedProblem({ cs: "x" }, ["cs", "en"])).toBeNull();
    expect(translatedProblem({ de: "x" }, ["cs", "en"])).toMatch(/unknown/);
    expect(translatedProblem({ cs: " " }, ["cs"])).toMatch(/at least one/);
    expect(translatedProblem({ cs: "xx" }, ["cs"], { max: 1 })).toMatch(/longer/);
  });
});

describe("languages and formatting", () => {
  it("describes and negotiates languages", () => {
    expect(languages(["cs", "fr"]).map((l) => l.badge)).toEqual(["CZ", "FR"]);
    expect(negotiate("cs-CZ,cs;q=0.9,en;q=0.8", ["en", "cs"])).toBe("cs");
    expect(negotiate(["fr-FR"], ["en", "cs"])).toBe("en");
  });

  it("formats money, dates and weekdays by locale", () => {
    expect(formatMoney(1950, "CZK", "cs").replace(/\s/g, " ")).toBe("1 950 Kč");
    expect(formatMoney(12.5, "EUR", "en")).toBe("€12.50");
    expect(formatDate("2026-11-30", "cs", "short")).toBe("30.11.26");
    expect(weekdayNames("en", "short")[0]).toBe("Mon");
  });
});
