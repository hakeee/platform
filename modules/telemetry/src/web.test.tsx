import { button, byLabel, click, mountWeb, submit, type, unmountWeb, until } from "@hakeee/testing/web";
import { act } from "react";
import { createTestHost } from "@hakeee/testing";
import { afterEach, describe, expect, it } from "vitest";
import type { ClickHouse } from "./clickhouse.js";
import { telemetryContract } from "./contract.js";
import type { Compiled } from "./query.js";
import { createTelemetryServer } from "./server.js";
import { telemetryWeb } from "./web.js";

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const span = (spanId: string, parentSpanId: string, name: string, startMs: number, durationMs: number, extra: Record<string, unknown> = {}) => ({
  time: new Date(startMs).toISOString(),
  startMs,
  traceId: TRACE,
  spanId,
  parentSpanId,
  service: "demo",
  name,
  kind: "Server",
  durationMs,
  status: "Unset",
  statusMessage: "",
  host: "demo",
  attributes: {},
  resource: { "service.name": "demo" },
  ...extra,
});

/** Answers by what the SQL asks for, and remembers every query. */
function store() {
  const asked: Compiled[] = [];
  const now = Date.now();
  const clickhouse: ClickHouse = {
    async rows<T>(query: Compiled) {
      asked.push(query);
      const { sql } = query;
      const logs = sql.includes("FROM otel_logs");
      let rows: unknown[] = [];
      const minute = Math.floor(now / 60_000) * 60_000;
      if (sql.startsWith("SELECT count() AS count, countIf(")) rows = [{ count: 9, errors: 5, p95Ms: 38 }];
      else if (sql.includes("LEFT JOIN"))
        rows = [
          { from: "demo-web", to: "demo", external: 0, calls: 195, errors: 2, p95Ms: 31 },
          { from: "demo", to: "127.0.0.1:8123", external: 1, calls: 40, errors: 0, p95Ms: 3 },
        ];
      else if (sql.includes("ARRAY JOIN"))
        rows = [
          { key: "host", value: "demo", count: 12 },
          { key: "host", value: "atlas", count: 3 },
          { key: "status", value: "Error", count: 2 },
          { key: "status", value: "Ok", count: 9 },
          { key: "name", value: "notes.create", count: 5 },
        ];
      else if (sql.includes("GROUP BY name ORDER BY requests")) rows = [{ name: "demo", requests: 380, errors: 2, p95Ms: 11 }];
      else if (sql.includes("GROUP BY name, start")) rows = [{ name: "demo", start: Math.floor(now / 120_000) * 120_000, n: 5 }];
      else if (sql.includes("GROUP BY start")) rows = [{ start: minute, count: 9, errors: 2 }];
      else if (sql.includes("GROUP BY value"))
        rows = [
          {
            value: "notes.create",
            count: 12,
            errors: 2,
            avgMs: 40,
            p50Ms: 30,
            p95Ms: 38,
            maxMs: 55,
            sample: "",
            first: new Date(now - 3_600_000).toISOString(),
            latest: new Date(now).toISOString(),
            latestTrace: TRACE,
          },
          {
            value: "rules.catalog",
            count: 4,
            errors: 1,
            avgMs: 18,
            p50Ms: 15,
            p95Ms: 19,
            maxMs: 21,
            sample: "",
            first: new Date(now - 1_800_000).toISOString(),
            latest: new Date(now - 60_000).toISOString(),
            latestTrace: TRACE,
          },
        ];
      else if (sql.includes("GROUP BY name") && sql.includes("FROM otel_traces"))
        rows = [{ name: "demo", services: ["demo", "demo-web"], spans: 40, requests: 12, errors: 2, p95Ms: 31.5, lastSeen: new Date(now).toISOString() }];
      else if (sql.includes("GROUP BY name")) rows = [{ name: "atlas", logLines: 7, logErrors: 1, lastSeen: new Date(now - 60_000).toISOString() }];
      else if (sql.includes("otel_traces_trace_id_ts") && !logs)
        rows = [
          span("a", "", "notes.create", now, 38),
          span("b", "a", "POST /m/notes/rpc/:op", now + 3, 30, { attributes: { "http.response.status_code": "500" } }),
          span("c", "b", "rules.catalog", now + 5, 18, { status: "Error", statusMessage: "rules timed out", attributes: { "hakeee.outcome": "error" } }),
        ];
      else if (sql.includes("otel_traces_trace_id_ts"))
        rows = [
          { time: new Date(now + 6).toISOString(), traceId: TRACE, spanId: "c", service: "demo", severity: "ERROR", body: "catalog timed out", host: "demo" },
        ];
      else if (sql.includes("TraceId = ''"))
        rows = [
          { time: new Date(now + 7).toISOString(), traceId: "", spanId: "", service: "demo", severity: "INFO", body: "dev server started", host: "demo" },
        ];
      else if (!logs)
        rows = [
          {
            time: new Date(now).toISOString(),
            traceId: TRACE,
            spanId: "a",
            parentSpanId: "",
            service: "demo",
            name: "notes.create",
            kind: "Server",
            durationMs: 380,
            status: "Error",
            host: "demo",
          },
        ];
      return rows as T[];
    },
  };
  return { clickhouse, asked };
}

afterEach(unmountWeb);

function setup(path: string) {
  const { clickhouse, asked } = store();
  const t = createTestHost([createTelemetryServer({ clickhouse, checkMs: 0 })]);
  const web = mountWeb(t, { serve: [telemetryContract], modules: [telemetryWeb], path, language: "en" });
  return { web, asked, telemetry: t.host.client(telemetryContract), as: t.as };
}

/** Picks an option of a native select. */
async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("telemetry web", () => {
  it("lists hosts with their health, linking to searches", async () => {
    const { web } = setup("/telemetry");
    await until(() => expect(web.container.textContent).toContain("atlas"));
    const text = web.container.textContent!;
    expect(text).toContain("demo-web");
    expect(text).toContain("31.5 ms");
    expect(web.container.querySelector("svg[aria-label^='Requests over the range, per 2 min']")).toBeTruthy();
    const errors = Array.from(web.container.querySelectorAll("a")).find((a) => a.textContent === "2")!;
    expect(decodeURIComponent(errors.getAttribute("href")!.replaceAll("+", " "))).toBe("/telemetry/search?signal=traces&q=host=demo status=Error&last=1h");
    await click(Array.from(web.container.querySelectorAll("a")).find((a) => a.textContent === "atlas")!);
    expect(web.history.location()).toBe("/telemetry/search?signal=logs&q=host%3Datlas&last=1h");
  });

  it("searches by the query in the address and refuses a bad one before asking", async () => {
    const { web, asked } = setup("/telemetry/search?signal=traces&q=service%3Ddemo+duration%3E250ms&last=15m");
    await until(() => expect(web.container.textContent).toContain("1 row, newest first"));
    const search = asked.find((a) => a.sql.includes("ORDER BY Timestamp DESC"))!;
    expect(search.sql).toContain("Duration > {p2:UInt64}");
    expect(search.params).toMatchObject({ p0: 900, p1: "demo", p2: 250_000_000 });
    expect(web.container.querySelector(`a[href="/telemetry/traces/${TRACE}"]`)!.textContent).toBe("notes.create");
    expect(byLabel<HTMLInputElement>("Query").value).toBe("service=demo duration>250ms");

    const before = asked.length;
    await type(byLabel("Query"), "duration>slow");
    await submit(byLabel("Query").closest("form")!);
    await until(() => expect(web.container.textContent).toContain("The query can't run"));
    expect(web.history.location()).toBe("/telemetry/search?signal=traces&q=duration%3Eslow&last=15m");
    expect(asked.length).toBe(before);
  });

  it("charts matches over time and zooms into a column", async () => {
    const { web } = setup("/telemetry/search?signal=traces&q=service%3Ddemo&last=1h");
    await until(() => expect(web.container.querySelectorAll("[data-bucket]").length).toBeGreaterThanOrEqual(60));
    const columns = web.container.querySelectorAll("[data-bucket]");
    const latest = columns[columns.length - 1]!;
    expect(latest.querySelectorAll("[style*=background]")).toHaveLength(2);
    await click(latest);
    const location = new URL(web.history.location(), "http://x");
    expect(location.pathname).toBe("/telemetry/search");
    expect(location.searchParams.get("q")).toBe("service=demo");
    const from = Date.parse(location.searchParams.get("from")!);
    expect(Date.parse(location.searchParams.get("to")!) - from).toBe(60_000);
    expect(location.searchParams.get("last")).toBeNull();
    // The window is the range now, shown beside the presets.
    await until(() => expect(web.container.querySelector('[role=radiogroup][aria-label="Range"] [aria-checked="true"]')!.textContent).toContain("–"));
  });

  it("offers facet chips, removable filter chips and a grouped view that drills into rows", async () => {
    const { web, asked } = setup("/telemetry/search?signal=traces&q=service%3Ddemo&last=1h");
    const button = (text: string) => Array.from(web.container.querySelectorAll("button")).find((b) => b.textContent === text)!;
    const decoded = () => decodeURIComponent(web.history.location().replaceAll("+", " "));

    await until(() => expect(web.container.textContent).toContain("Error · 2"));
    await click(button("Error · 2"));
    await until(() => expect(decoded()).toContain("status=Error"));
    const properties = () =>
      Array.from(web.container.querySelectorAll("input"))
        .filter((i) => i.getAttribute("aria-label") === "Property")
        .map((i) => (i as HTMLInputElement).value);
    await until(() => expect(properties()).toContain("status"));
    // Removing the builder row for status clears the facet again.
    const removeButtons = Array.from(web.container.querySelectorAll("button")).filter((b) => b.getAttribute("aria-label") === "Remove condition");
    await click(removeButtons[properties().indexOf("status")]!);
    await until(() => expect(decoded()).not.toContain("status=Error"));
    await until(() => expect(properties()).not.toContain("status"));

    await click(button("Grouped"));
    await until(() => expect(web.container.textContent).toContain("rules.catalog"));
    expect(web.container.textContent).toContain("Most matches");
    expect(asked.some((a) => a.sql.includes("GROUP BY value"))).toBe(true);
    await click(button("notes.create"));
    await until(() => expect(decoded()).toContain("name=notes.create"));
    expect(decoded()).not.toContain("by=name");
  });

  it("builds conditions and an OR group in the filter builder", async () => {
    const { web } = setup("/telemetry/search?signal=traces&q=service%3Ddemo&last=1h");
    const button = (text: string) => Array.from(web.container.querySelectorAll("button")).find((b) => b.textContent === text)!;
    const properties = () =>
      Array.from(web.container.querySelectorAll("input"))
        .filter((i) => i.getAttribute("aria-label") === "Property")
        .map((i) => i as HTMLInputElement);
    const decoded = () => decodeURIComponent(web.history.location().replaceAll("+", " "));

    await until(() => expect(properties().map((i) => i.value)).toEqual(["service"]));
    await click(button("Add condition"));
    await until(() => expect(properties()).toHaveLength(2));
    const added = properties().at(-1)!;
    await type(added, "status");
    await act(async () => void added.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await until(() => expect(decoded()).toContain("status="));

    // A subgroup, flipped to "match any", shows as an OR group in the query.
    await click(button("Add group"));
    const anyButtons = () => Array.from(web.container.querySelectorAll("button")).filter((b) => b.textContent === "Match any");
    await until(() => expect(anyButtons()).toHaveLength(2));
    const addCondition = () => Array.from(web.container.querySelectorAll("button")).filter((b) => b.textContent === "Add condition");
    // The subgroup renders before the root's own add buttons, so its "Add condition" is the first.
    await click(addCondition()[0]!);
    await until(() => expect(properties()).toHaveLength(4));
    await click(anyButtons().at(-1)!);
    await until(() => expect(decoded()).toContain("OR"));
  });

  it("maps who calls whom and searches a box's spans", async () => {
    const { web } = setup("/telemetry/map?last=15m");
    await until(() => expect(web.container.querySelectorAll("[data-node]")).toHaveLength(3));
    expect(web.container.textContent).toContain("195 calls · 2 failed");
    await click(web.container.querySelector('[data-node="127.0.0.1:8123"]')!);
    expect(decodeURIComponent(web.history.location().replaceAll("+", " "))).toBe(
      "/telemetry/search?signal=traces&q=kind=Client attr.server.address=127.0.0.1&last=15m",
    );
  });

  it("shows a trace as a waterfall, a picked span's attributes and the trace's logs", async () => {
    const { web } = setup(`/telemetry/traces/${TRACE}`);
    await until(() => expect(web.container.querySelectorAll("[role=treeitem]")).toHaveLength(3));
    const text = () => web.container.textContent!;
    expect(web.container.querySelector("h1")!.textContent).toBe("notes.create");
    expect(text()).toContain("3 spans");
    expect(text()).toContain("1 error");
    expect(text()).toContain("catalog timed out");
    expect(text()).toContain("Around this trace");
    expect(text()).toContain("dev server started");
    await click(web.container.querySelector('[role=treeitem][data-error="true"]')!);
    await until(() => expect(text()).toContain("rules timed out"));
    expect(web.container.querySelector('section[aria-label="rules.catalog"]')!.textContent).toContain("hakeee.outcome");
  });

  it("saves a search with an alert, and shows it with its state on the saved page", async () => {
    const { web, telemetry, as } = setup("/telemetry/search?signal=traces&q=host%3Ddemo");
    await until(() => expect(web.container.textContent).toContain("Save search"));
    await click(button("Save search"));
    const name = byLabel<HTMLInputElement>("Name");
    expect(name.value).toBe("host=demo");
    await type(name, "Demo failures");
    await choose(byLabel<HTMLSelectElement>("Alert me"), "errors");
    await type(byLabel("is above"), "2");
    await choose(byLabel<HTMLSelectElement>("over the last"), "5m");
    await submit(name);
    await until(() => expect(web.container.querySelector("[role=status]")?.textContent).toContain("Saved"));
    expect((await telemetry.queries.saved(as(1, 1), {})).saved[0]).toMatchObject({
      name: "Demo failures",
      query: "host=demo",
      alert: { measure: "errors", above: 2, window: "5m" },
    });

    // The checker finds 5 failed in the window: firing.
    await telemetry.commands.checkAlerts(as(1, 1), {});
    await click(web.container.querySelector("[role=status] a")!);
    await until(() => expect(web.container.textContent).toContain("Saved searches"));
    await until(() => expect(web.container.textContent).toContain("Firing"));
    const text = web.container.textContent!;
    expect(text).toContain("Demo failures");
    expect(text).toContain("Alerts when failed matches over the last 5m is above 2");
    expect(text).toContain("5 at the last check");
    await until(() => expect(web.container.querySelector("svg[aria-label='Matches over the range']")).toBeTruthy());

    await click(button("Remove"));
    await click(button("Remove?"));
    await until(() => expect(web.container.textContent).toContain("Nothing saved yet"));
  });
});
