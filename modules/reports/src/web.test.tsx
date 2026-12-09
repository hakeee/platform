import { button, byLabel, click, mountWeb, unmountWeb, until } from "@hakeee/testing/web";
import { createWebHost, memoryHistory } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { reportsContract } from "./contract.js";
import { shop, shopContract } from "./reports.test.js";
import { createReportsServer } from "./server.js";
import { formatValue, reportsWeb } from "./web.js";

// User 1 arranges dashboards.
const access = (caller: { userId: number }, action: string) => action !== "reports:manage" || caller.userId === 1;
const authorize = async (caller: { userId: number }, action: string) => access(caller, action);

afterEach(unmountWeb);

function setup() {
  const t = createTestHost([shop, createReportsServer({ now: () => Date.UTC(2026, 11, 9, 12), metrics: [shopContract] })], { authorize: authorize as never });
  const reports = t.host.client(reportsContract);
  const mount = (userId = 1) =>
    mountWeb(t, { serve: [reportsContract, shopContract], modules: [reportsWeb], path: "/reports", language: "en", userId, access });
  return { ...t, reports, mount };
}
const text = () => document.body.textContent ?? "";
const select = (el: HTMLSelectElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });

describe("reports web", () => {
  it("formats values by unit", () => {
    expect(formatValue(1.5, "hours", "en")).toBe("1.5 h");
    expect(formatValue(1234.5, "count", "en")).toBe("1,234.5");
    expect(formatValue(12.34, "percent", "en")).toBe("12.3 %");
  });

  it("builds a dashboard from the sources' metrics and shows it with changes and bars", async () => {
    const { mount, reports, as } = setup();
    mount(1);
    await click(await until(() => button("New dashboard")));
    await select(await until(() => byLabel<HTMLSelectElement>("Metric")), "shop/sales");
    await select(byLabel<HTMLSelectElement>("Period"), "thisMonth");
    await click(button("Bars"));
    await click(button("Add a tile"));
    await select(byLabel<HTMLSelectElement>("Metric"), "shop/stock");
    await click(button("Add a tile"));
    await click(button("Move earlier: Stock"));
    await click(button("Save"));
    await until(() => expect(document.querySelector('article[aria-label="Sales"]')).not.toBeNull());
    const [d] = await reports.queries.dashboards(as(1, 1), {});
    expect(d!.tiles.map((x) => [x.metric, x.chart])).toEqual([
      ["stock", "number"],
      ["sales", "bars"],
    ]);
    const sales = document.querySelector('article[aria-label="Sales"]')!;
    await until(() => expect(sales.querySelector("[data-value]")?.getAttribute("data-value")).toBe("550"));
    expect(sales.textContent).toContain("▲ 450% vs the period before");
    expect(sales.querySelector('[role="img"]')?.getAttribute("aria-label")).toContain("2026-12-08:");
    expect(document.querySelector('article[aria-label="Stock"]')?.textContent).toContain("Now");
  });

  it("shows dashboards to everyone, arranged only by managers", async () => {
    const { mount, reports, as } = setup();
    await reports.commands.saveDashboard(as(1, 1), { name: "Money", tiles: [{ id: "a", source: "shop", metric: "sales", period: "7d", chart: "number" }] });
    mount(4);
    // User 4 sees half the sales.
    await until(() => expect(document.querySelector("[data-value]")?.getAttribute("data-value")).toBe("175"));
    expect(() => button("Arrange")).toThrow();
    expect(text()).toContain("Last 7 days");
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [reportsWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
