import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { defineMetrics, measureQuery, metricsQuery } from "@hakeee/module-kit/metrics";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { reportsContract } from "./contract.js";
import { createReportsServer, periodRange } from "./server.js";

// A source with sales per day; user 4 only sees half of them.
export const shopContract = defineContract({ id: "shop", version: 1, queries: { metrics: metricsQuery, measure: measureQuery } });
const SALES = [
  { date: "2026-11-05", value: 100 },
  { date: "2026-12-01", value: 200 },
  { date: "2026-12-08", value: 300 },
  { date: "2026-12-09", value: 50 },
];
const shopMetrics = defineMetrics<{ userId: number }>({
  sales: {
    label: { en: "Sales", cs: "Tržby" },
    unit: "money",
    currency: () => "CZK",
    points: (call) => SALES.map((s) => ({ ...s, value: call.userId === 4 ? s.value / 2 : s.value })),
  },
  stock: { label: "Stock", unit: "count", current: () => 7 },
});
export const shop = defineServerModule({
  contract: shopContract,
  implement: () => ({ queries: { metrics: shopMetrics.catalog, measure: shopMetrics.measure } }),
});
const appMetrics = defineMetrics<{ userId: number }>({ clients: { label: "New clients", unit: "count", points: () => [{ date: "2026-12-02", value: 2 }] } });

// User 1 arranges dashboards. Wednesday 9 December 2026.
const authorize = async (caller: { userId: number }, action: string) => action !== "reports:manage" || caller.userId === 1;
function setup() {
  const t = createTestHost(
    [shop, createReportsServer({ now: () => Date.UTC(2026, 11, 9, 12), timeZone: "Europe/Prague", metrics: [shopContract], own: appMetrics as never })],
    { authorize: authorize as never },
  );
  return { ...t, reports: t.host.client(reportsContract) };
}

describe("periods", () => {
  it("runs up to today and compares with the same span before", () => {
    expect(periodRange("7d", "2026-12-09")).toEqual({ from: "2026-12-03", to: "2026-12-09", previous: { from: "2026-11-26", to: "2026-12-02" }, by: "day" });
    expect(periodRange("thisWeek", "2026-12-09")).toMatchObject({ from: "2026-12-07", previous: { from: "2026-11-30", to: "2026-12-02" } });
    expect(periodRange("thisMonth", "2026-03-31")).toMatchObject({ from: "2026-03-01", previous: { from: "2026-02-01", to: "2026-02-28" } });
    expect(periodRange("lastMonth", "2026-12-09")).toMatchObject({ from: "2026-11-01", to: "2026-11-30", previous: { from: "2026-10-01", to: "2026-10-31" } });
    expect(periodRange("thisQuarter", "2026-12-09")).toMatchObject({ from: "2026-10-01", by: "week" });
    expect(periodRange("12m", "2026-12-09")).toMatchObject({ from: "2026-01-01", previous: { from: "2025-01-01", to: "2025-12-09" }, by: "month" });
  });
});

describe("reports", () => {
  it("lists the sources' metrics and the app's own", async () => {
    const { reports, as } = setup();
    expect(await reports.queries.catalog(as(3, 1), { language: "cs" })).toEqual([
      { source: "app", key: "clients", label: "New clients", unit: "count", kind: "period" },
      { source: "shop", key: "sales", label: "Tržby", unit: "money", kind: "period" },
      { source: "shop", key: "stock", label: "Stock", unit: "count", kind: "current" },
    ]);
  });

  it("measures a period as the caller, with the span before", async () => {
    const { reports, as } = setup();
    expect(await reports.queries.measure(as(3, 1), { source: "shop", metric: "sales", period: "thisMonth", by: "week" })).toEqual({
      from: "2026-12-01",
      to: "2026-12-09",
      total: 550,
      previous: 100,
      series: [
        { key: "2026-11-30", value: 200 },
        { key: "2026-12-07", value: 350 },
      ],
      currency: "CZK",
    });
    expect((await reports.queries.measure(as(4, 1), { source: "shop", metric: "sales", period: "thisMonth" })).total).toBe(275);
    expect(await reports.queries.measure(as(3, 1), { source: "shop", metric: "stock", period: "7d" })).toMatchObject({ total: 7, previous: null, series: [] });
    expect((await reports.queries.measure(as(3, 1), { source: "app", metric: "clients", period: "thisMonth" })).total).toBe(2);
    await expect(reports.queries.measure(as(3, 1), { source: "nope", metric: "x", period: "7d" })).rejects.toThrow(/no metrics source/);
    await expect(reports.queries.measure(as(3, 1), { source: "shop", metric: "x", period: "7d" })).rejects.toThrow(/no metric "x"/);
    const { filename, text } = await reports.queries.csv(as(3, 1), { source: "shop", metric: "sales", period: "lastMonth", by: "month" });
    expect(filename).toBe("shop-sales-2026-11-01-2026-11-30.csv");
    expect(text.replace("﻿", "")).toBe("Period,Sales (CZK)\r\n2026-11,100\r\n");
  });

  it("keeps dashboards per org, arranged by managers", async () => {
    const { reports, as } = setup();
    const tiles = [{ id: "a", source: "shop", metric: "sales", period: "thisMonth" as const, chart: "bars" as const }];
    await expect(reports.commands.saveDashboard(as(3, 1), { name: "Money", tiles })).rejects.toThrow(/reports:manage/);
    const d = await reports.commands.saveDashboard(as(1, 1), { name: "Money", tiles });
    expect(d).toMatchObject({ name: "Money", tiles });
    await expect(reports.commands.saveDashboard(as(1, 1), { id: d.id, name: "x", tiles: [...tiles, ...tiles] })).rejects.toThrow(/same id/);
    await expect(reports.commands.saveDashboard(as(1, 1), { name: "x", tiles: [{ ...tiles[0]!, source: "nope" }] })).rejects.toThrow(/no metrics source/);
    expect((await reports.queries.dashboards(as(3, 1), {})).map((x) => x.name)).toEqual(["Money"]);
    expect(await reports.queries.dashboards(as(3, 2), {})).toEqual([]);
    await expect(reports.commands.saveDashboard(as(1, 2), { id: d.id, name: "Mine", tiles: [] })).rejects.toThrow(/no such dashboard/);
    expect(await reports.commands.removeDashboard(as(1, 1), { id: d.id })).toEqual({ removed: true });
  });
});
