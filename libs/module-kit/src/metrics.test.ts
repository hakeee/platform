import { describe, expect, it } from "vitest";
import { bucketOf, bucketsBetween, defineMetrics } from "./metrics.js";

describe("metrics", () => {
  it("buckets dates by day, Monday weeks and months", () => {
    expect(bucketOf("2026-12-09", "week")).toBe("2026-12-07");
    expect(bucketOf("2026-12-07", "week")).toBe("2026-12-07");
    expect(bucketOf("2026-12-06", "week")).toBe("2026-11-30");
    expect(bucketOf("2026-12-09", "month")).toBe("2026-12");
    expect(bucketsBetween("2026-11-28", "2026-12-09", "week")).toEqual(["2026-11-23", "2026-11-30", "2026-12-07"]);
    expect(bucketsBetween("2026-11-30", "2027-01-01", "month")).toEqual(["2026-11", "2026-12", "2027-01"]);
  });

  it("sums points into a total and a series with empty buckets, and reports current values", async () => {
    const m = defineMetrics<{ userId: number }>({
      hours: {
        label: { en: "Hours", cs: "Hodiny" },
        unit: "hours",
        points: () => [
          { date: "2026-12-01", value: 1.5 },
          { date: "2026-12-03", value: 0.1 },
          { date: "2026-12-03", value: 0.2 },
          { date: "2026-12-20", value: 9 }, // outside: dropped
        ],
      },
      owed: { label: "Owed", unit: "money", current: () => 1200, currency: () => "CZK" },
    });
    expect(m.catalog({ userId: 1 }, { language: "cs" })).toEqual([
      { key: "hours", label: "Hodiny", unit: "hours", kind: "period" },
      { key: "owed", label: "Owed", unit: "money", kind: "current" },
    ]);
    expect(await m.measure({ userId: 1 }, { metric: "hours", from: "2026-12-01", to: "2026-12-04", by: "day" })).toEqual({
      total: 1.8,
      series: [
        { key: "2026-12-01", value: 1.5 },
        { key: "2026-12-02", value: 0 },
        { key: "2026-12-03", value: 0.3 },
        { key: "2026-12-04", value: 0 },
      ],
    });
    expect(await m.measure({ userId: 1 }, { metric: "owed", from: "2026-12-01", to: "2026-12-04" })).toEqual({ total: 1200, series: [], currency: "CZK" });
    await expect(m.measure({ userId: 1 }, { metric: "nope", from: "2026-12-01", to: "2026-12-04" })).rejects.toThrow(/no metric/);
    await expect(m.measure({ userId: 1 }, { metric: "hours", from: "2026-12-05", to: "2026-12-04" })).rejects.toThrow(/before/);
  });
});
