import { describe, expect, it } from "vitest";
import { defineKnobs, knobInfo } from "./knobs.js";

const L = (en: string, cs: string) => ({ en, cs });

describe("knobs", () => {
  const knobs = defineKnobs({
    view: {
      label: L("Opens on", "Otevře se na"),
      default: "board",
      choices: [
        { value: "board", label: L("Board", "Nástěnka") },
        { value: "list", label: L("List", "Seznam") },
      ],
    },
  });

  it("serves its catalog per language", () => {
    const [view] = knobs.catalog(undefined, { language: "cs" });
    expect(knobInfo.parse(view)).toEqual({
      key: "view",
      label: "Otevře se na",
      default: "board",
      choices: [
        { value: "board", label: "Nástěnka" },
        { value: "list", label: "Seznam" },
      ],
    });
    expect(knobs.values("view")).toEqual(["board", "list"]);
    expect(knobs.catalog(undefined, { language: "sv" })[0]!.label).toBe("Opens on");
  });

  it("refuses knobs that can't work", () => {
    const one = [{ value: "a", label: "A" }];
    const two = [...one, { value: "b", label: "B" }];
    expect(() => defineKnobs({ x: { label: "X", default: "a", choices: one } })).toThrow(/two choices/);
    expect(() => defineKnobs({ x: { label: "X", default: "c", choices: two } })).toThrow(/isn't one of/);
    expect(() => defineKnobs({ "a.b": { label: "X", default: "a", choices: two } })).toThrow(/camelCase/);
    expect(() => defineKnobs({ x: { label: "X", default: "a", choices: [...two, { value: "a", label: "again" }] } })).toThrow(/twice/);
  });
});
