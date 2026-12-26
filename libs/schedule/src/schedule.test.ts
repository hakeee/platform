import { describe, expect, it } from "vitest";
import {
  addDays,
  addMonths,
  monthEnd,
  datesIn,
  findClashes,
  freeStarts,
  indexOf,
  inWeek,
  mergeBusy,
  occurrences,
  onTurn,
  parseOccurrenceKey,
  rangeProblem,
  rotateRota,
  share,
  termDates,
  timeOf,
  todayIn,
  weekdayOf,
  zonedToUtc,
} from "./index.js";

describe("dates", () => {
  it("does calendar arithmetic without time zone shifts", () => {
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30"); // across the European DST change
    expect(weekdayOf("2026-11-30")).toBe(0); // a Monday
    expect(inWeek("2026-12-03", 4)).toBe("2026-12-04");
    expect(rangeProblem({ from: "2026-01-01", to: "2028-06-01" })).toMatch(/at most/);
    expect(rangeProblem({ from: "2026-02-01", to: "2026-01-01" })).toMatch(/before/);
  });
});

describe("recurrence", () => {
  it("lists weekly dates in a range and respects the end", () => {
    const rule = { startDate: "2026-11-02", endDate: "2026-11-30", everyDays: 7 };
    expect(datesIn(rule, { from: "2026-11-10", to: "2026-12-31" })).toEqual(["2026-11-16", "2026-11-23", "2026-11-30"]);
    expect(datesIn({ startDate: "2026-11-02", everyDays: 0 }, { from: "2026-11-01", to: "2026-11-30" })).toEqual(["2026-11-02"]);
    expect(indexOf(rule, "2026-11-16")).toBe(2);
    expect(indexOf(rule, "2026-11-17")).toBeNull();
  });

  it("makes terms with regular breaks and holidays", () => {
    const term = { startDate: "2026-09-07", everyDays: 7, count: 5, breakEvery: 3, breakDates: ["2026-10-05"] };
    expect(termDates(term)).toEqual({
      dates: ["2026-09-07", "2026-09-14", "2026-09-28", "2026-10-19", "2026-10-26"],
      breaks: ["2026-09-21", "2026-10-05", "2026-10-12"],
    });
    expect(termDates({ ...term, breakDates: [], breakStart: 1 }).dates[0]).toBe("2026-09-14");
  });

  it("applies exceptions, including a move into the range from outside it", () => {
    const series = { id: 9, rule: { startDate: "2026-11-02", everyDays: 7 }, time: "18:00", durationMinutes: 60 };
    const list = occurrences(series, { from: "2026-11-09", to: "2026-11-22" }, [
      { date: "2026-11-09", cancelled: true },
      { date: "2026-11-16", newDate: "2026-11-17", newTime: "17:00" },
      { date: "2026-11-02", newDate: "2026-11-21" },
    ]);
    expect(list.map((o) => [o.key, o.date, o.time, o.cancelled, o.index])).toEqual([
      ["9:2026-11-09", "2026-11-09", "18:00", true, 1],
      ["9:2026-11-16", "2026-11-17", "17:00", false, 2],
      ["9:2026-11-02", "2026-11-21", "18:00", false, 0],
    ]);
    expect(parseOccurrenceKey("plan-3:2026-11-16")).toEqual({ seriesId: "plan-3", date: "2026-11-16" });
  });
});

describe("rotas and shares", () => {
  it("assigns turns and rotates", () => {
    const rota = [[1], [2, 3]];
    expect([0, 1, 2].map((i) => onTurn(rota, i))).toEqual([[1], [2, 3], [1]]);
    expect(rotateRota(rota, 1)).toEqual([[2, 3], [1]]);
    expect(share(1001, 2)).toBe(501);
  });
});

describe("clashes and free time", () => {
  it("finds person and resource clashes", () => {
    const a = { key: "a", date: "2026-11-30", time: "10:00", durationMinutes: 60, people: [1], resources: ["hall"] };
    const b = { key: "b", date: "2026-11-30", time: "10:30", durationMinutes: 60, people: [1], resources: ["field"] };
    const c = { key: "c", date: "2026-11-30", time: "11:00", durationMinutes: 30, people: [2], resources: ["hall"] };
    const clashes = findClashes([a, b, c]);
    expect(clashes.get("a")?.map((x) => [x.reason, x.with.key])).toEqual([["person", "b"]]);
    expect(clashes.get("c")).toBeUndefined(); // touches a's end, overlaps nothing in the hall
  });

  it("finds free starts and merges busy time", () => {
    expect(freeStarts({ from: 540, to: 720 }, [[600, 660]], 60).map(timeOf)).toEqual(["09:00", "11:00"]);
    expect(
      mergeBusy([
        [600, 660],
        [540, 610],
        [700, 720],
      ]),
    ).toEqual([
      [540, 660],
      [700, 720],
    ]);
  });

  it("converts wall-clock time in a zone to UTC, also across DST", () => {
    expect(new Date(zonedToUtc("2026-07-01", "18:00", "Europe/Prague")).toISOString()).toBe("2026-07-01T16:00:00.000Z");
    expect(new Date(zonedToUtc("2026-12-01", "18:00", "Europe/Prague")).toISOString()).toBe("2026-12-01T17:00:00.000Z");
    expect(todayIn("Europe/Prague", Date.UTC(2026, 10, 30, 23, 30))).toBe("2026-12-01");
  });
});

describe("months", () => {
  it("move by whole months without spilling over, and know their last day", () => {
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-11-05", 3)).toBe("2027-02-05");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
    expect(monthEnd("2026-12")).toBe("2026-12-31");
    expect(monthEnd("2028-02-10")).toBe("2028-02-29");
  });
});
