import { describe, expect, it } from "vitest";
import { fold, matchesSearch } from "./text.js";

describe("search text", () => {
  it("ignores case and accents, and needs every word", () => {
    expect(fold("Šárka Dvořáková")).toBe("sarka dvorakova");
    expect(matchesSearch("sarka dvor", "Šárka", "Dvořáková")).toBe(true);
    expect(matchesSearch("sarka novak", "Šárka Dvořáková")).toBe(false);
    expect(matchesSearch("  ", "anything")).toBe(true);
  });
});
