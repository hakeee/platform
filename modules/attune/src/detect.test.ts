import { describe, expect, it } from "vitest";
import { addDays, choiceKey, detect, emptySignals, KEEP_DAYS, MAX_KEYS, merge, pageKey, topPlaces, weekdayOf, type CountIn, type Signals } from "./detect.js";

const TODAY = "2026-12-14"; // a Monday
const client = { href: "/clients/4", contractId: "clients", page: "detail" };
const visit = (day: string, part: number, place = client, count = 1): CountIn => ({ day, part, key: pageKey(place.href), count, place });
const other = (day: string): CountIn => ({ day, part: 2, key: "c:tasks.add", count: 1 });

function signals(counts: CountIn[]): Signals {
  return merge(emptySignals(), counts, [], TODAY);
}

describe("merge", () => {
  it("adds counts per day and part, remembers places and recent visits", () => {
    const s = merge(emptySignals(), [visit(TODAY, 1), visit(TODAY, 1, client, 2), visit(TODAY, 3)], [{ ...client, at: "t1" }], TODAY);
    expect(s.counts[pageKey("/clients/4")]).toEqual({ [TODAY]: [0, 3, 0, 1] });
    expect(s.places[pageKey("/clients/4")]).toEqual(client);
    const later = merge(
      s,
      [],
      [
        { href: "/a", contractId: "a", page: "x", at: "t2" },
        { ...client, at: "t3" },
      ],
      TODAY,
    );
    expect(later.recent.map((r) => [r.href, r.at])).toEqual([
      ["/clients/4", "t3"],
      ["/a", "t2"],
    ]);
  });

  it("forgets what's older than it keeps, ignores far-off clocks and caps the keys", () => {
    const old = addDays(TODAY, -KEEP_DAYS - 1);
    const s = signals([visit(old, 1), visit(addDays(TODAY, 5), 1), other(TODAY)]);
    expect(s.counts[pageKey("/clients/4")]).toBeUndefined();
    expect(s.places[pageKey("/clients/4")]).toBeUndefined();
    const many = Array.from({ length: MAX_KEYS + 5 }, (_, i) => ({ day: TODAY, part: 1, key: `c:m.op${i}`, count: i < 5 ? 1 : 2 }));
    const capped = signals(many);
    expect(Object.keys(capped.counts)).toHaveLength(MAX_KEYS);
    expect(capped.counts["c:m.op0"]).toBeUndefined();
  });
});

describe("detect", () => {
  const mondays = (n: number) => Array.from({ length: n }, (_, i) => addDays(TODAY, -7 * i));
  const everyDay = (n: number) => Array.from({ length: n }, (_, i) => other(addDays(TODAY, -i)));

  it("notices a weekly routine: the same page, weekday and part of the day", () => {
    expect(weekdayOf(TODAY)).toBe(1);
    const s = signals([...everyDay(42), ...mondays(5).map((d) => visit(d, 1))]);
    const [best] = detect(s, { today: TODAY, nav: [] });
    expect(best).toMatchObject({
      subject: "pin:/clients/4",
      target: { kind: "pin", place: client },
      when: { weekday: 1, part: 1 },
      reason: { code: "routine", hits: 5, of: 6, weekday: 1, part: 1 },
    });
  });

  it("needs enough evidence, and counts only weeks the app was used", () => {
    expect(detect(signals([...everyDay(42), ...mondays(3).map((d) => visit(d, 1))]), { today: TODAY, nav: [] })).toEqual([]);
    // Four Mondays used at all, the page on all four: that's a routine (4 of 4).
    const sparse = signals(mondays(4).map((d) => visit(d, 1)));
    expect(detect(sparse, { today: TODAY, nav: [] })[0]?.reason).toMatchObject({ code: "routine", hits: 4, of: 4 });
    // Visited at different times of day: no routine.
    const scattered = signals([...everyDay(42), ...mondays(6).map((d, i) => visit(d, i % 4))]);
    expect(detect(scattered, { today: TODAY, nav: [] }).filter((c) => c.reason.code === "routine")).toEqual([]);
  });

  it("notices a page opened most days, but never suggests pinning what's in the nav", () => {
    const daily = Array.from({ length: 12 }, (_, i) => visit(addDays(TODAY, -i), i % 4));
    const s = signals([...everyDay(14), ...daily]);
    expect(detect(s, { today: TODAY, nav: [] })[0]).toMatchObject({ reason: { code: "frequent", hits: 12, of: 14 }, when: null });
    expect(detect(s, { today: TODAY, nav: ["/clients/4"] })).toEqual([]);
  });

  it("notices a nav entry never opened over weeks of use, only with that much history", () => {
    const reports = { href: "/reports", contractId: "reports", page: "list" };
    const used = Array.from({ length: 50 }, (_, i) => other(addDays(TODAY, -i * 2 + 40)));
    const s = signals([...everyDay(50), visit(addDays(TODAY, -60), 1, reports), ...used]);
    expect(detect(s, { today: TODAY, nav: ["/reports", "/clients/4"] }).map((c) => c.subject)).toEqual(["hide:/reports", "hide:/clients/4"]);
    expect(detect(signals(everyDay(30)), { today: TODAY, nav: ["/reports"] })).toEqual([]);
    expect(detect(signals([...everyDay(50), visit(addDays(TODAY, -3), 1, reports)]), { today: TODAY, nav: ["/reports"] })).toEqual([]);
  });

  it("notices a choice made again and again, unless it's already the value", () => {
    const pick = (day: string, value: string): CountIn => ({ day, part: 2, key: choiceKey("tasks", "view", value), count: 1 });
    const knob = { contractId: "tasks", key: "view", values: ["board", "list", "timeline"], current: "board" };
    const s = signals([
      pick(TODAY, "timeline"),
      pick(addDays(TODAY, -2), "timeline"),
      pick(addDays(TODAY, -5), "timeline"),
      pick(addDays(TODAY, -5), "timeline"),
    ]);
    expect(detect(s, { today: TODAY, nav: [], knobs: [knob] })[0]).toMatchObject({
      subject: "knob:tasks.view=timeline",
      target: { kind: "knob", contractId: "tasks", key: "view", value: "timeline" },
      reason: { code: "settled", hits: 3, of: 3 },
    });
    expect(detect(s, { today: TODAY, nav: [], knobs: [{ ...knob, current: "timeline" }] })).toEqual([]);
    const mixed = signals([pick(TODAY, "timeline"), pick(addDays(TODAY, -2), "list"), pick(addDays(TODAY, -5), "timeline")]);
    expect(detect(mixed, { today: TODAY, nav: [], knobs: [knob] })).toEqual([]);
  });

  it("ranks explicit choices first and keeps one candidate per subject", () => {
    const s = signals([
      ...everyDay(42),
      ...mondays(6).map((d) => visit(d, 1)),
      ...Array.from({ length: 12 }, (_, i) => visit(addDays(TODAY, -i), 1)),
      ...[0, 2, 4].map((n) => ({ day: addDays(TODAY, -n), part: 2, key: choiceKey("tasks", "view", "list"), count: 1 })),
    ]);
    const found = detect(s, { today: TODAY, nav: [], knobs: [{ contractId: "tasks", key: "view", values: ["board", "list"], current: "board" }] });
    expect(found.map((c) => [c.subject, c.reason.code])).toEqual([
      ["knob:tasks.view=list", "settled"],
      ["pin:/clients/4", "routine"],
    ]);
  });
});

describe("topPlaces", () => {
  it("lists the pages opened on most days", () => {
    const a = { href: "/a", contractId: "m", page: "a" };
    const s = signals([visit(TODAY, 1, a), visit(addDays(TODAY, -1), 1, a), visit(TODAY, 2), visit(addDays(TODAY, -40), 1, client)]);
    expect(topPlaces(s, TODAY)).toEqual([
      { ...a, days: 2 },
      { ...client, days: 1 },
    ]);
  });
});
