import { OperationError, type AnyContract } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { toCsv } from "@hakeee/export";
import { iso, json, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { type Bucket, type Measure, type MetricInfo } from "@hakeee/module-kit/metrics";
import { and, asc, eq } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { reportsContract, type CatalogItem, type Dashboard, type Period, type Tile } from "./contract.js";
import * as schema from "./schema.js";

const { reportsDashboard } = schema;

type MetricsClient = {
  queries: {
    metrics(call: Caller, input: { language?: string }): Promise<MetricInfo[]>;
    measure(call: Caller, input: { metric: string; from: string; to: string; by?: Bucket }): Promise<Measure>;
  };
};
/** The app's own metrics: `defineMetrics(…)` from `@hakeee/module-kit/metrics`. */
export interface OwnMetrics {
  catalog(call: Caller, input: { language?: string }): MetricInfo[] | Promise<MetricInfo[]>;
  measure(call: Caller, input: { metric: string; from: string; to: string; by?: Bucket }): Promise<Measure>;
}

export interface ReportsOptions extends ModuleOptions {
  /** Modules (and the app's contracts) with `metrics` and `measure` queries. */
  metrics: readonly AnyContract[];
  /** The app's own metrics, as source `app`. */
  own?: OwnMetrics;
  /** What "today" is, for periods. Default UTC. */
  timeZone?: string;
}

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => day(ms(d) + n * DAY);
/** `date` moved by whole months, the day kept or clamped to the month's end. */
const addMonths = (d: string, n: number) => {
  const [y, m, dd] = d.split("-").map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return day(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(dd, last)));
};
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
const monthEnd = (d: string) => addDays(addMonths(monthStart(d), 1), -1);

/**
 * A period's days up to `today` and the span just before it to compare
 * with: "this month" so far against last month up to the same day.
 */
export function periodRange(period: Period, today: string): { from: string; to: string; previous: { from: string; to: string }; by: Bucket } {
  const back = (from: string, to: string, by: Bucket) => {
    const days = (ms(to) - ms(from)) / DAY + 1;
    return { from, to, previous: { from: addDays(from, -days), to: addDays(from, -1) }, by };
  };
  switch (period) {
    case "7d":
      return back(addDays(today, -6), today, "day");
    case "30d":
      return back(addDays(today, -29), today, "day");
    case "thisWeek": {
      const from = addDays(today, -((new Date(ms(today)).getUTCDay() + 6) % 7));
      return { from, to: today, previous: { from: addDays(from, -7), to: addDays(today, -7) }, by: "day" };
    }
    case "thisMonth": {
      const from = monthStart(today);
      return { from, to: today, previous: { from: addMonths(from, -1), to: addMonths(today, -1) }, by: "day" };
    }
    case "lastMonth": {
      const from = addMonths(monthStart(today), -1);
      return { from, to: monthEnd(from), previous: { from: addMonths(from, -1), to: monthEnd(addMonths(from, -1)) }, by: "day" };
    }
    case "thisQuarter": {
      const m = Number(today.slice(5, 7));
      const from = `${today.slice(0, 4)}-${String(m - ((m - 1) % 3)).padStart(2, "0")}-01`;
      return { from, to: today, previous: { from: addMonths(from, -3), to: addMonths(today, -3) }, by: "week" };
    }
    case "thisYear": {
      const from = `${today.slice(0, 4)}-01-01`;
      return { from, to: today, previous: { from: addMonths(from, -12), to: addMonths(today, -12) }, by: "month" };
    }
    case "12m": {
      const from = addMonths(monthStart(today), -11);
      return { from, to: today, previous: { from: addMonths(from, -12), to: addMonths(today, -12) }, by: "month" };
    }
  }
}

export const todayIn = (timeZone: string, now: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));

export function createReportsServer(options: ReportsOptions) {
  const { orgOf, now } = resolveOptions(options);
  const sources = [...new Set(options.metrics)];
  for (const c of sources) {
    const q = (c as { queries?: object }).queries ?? {};
    if (!("metrics" in q && "measure" in q)) throw new Error(`reports source "${c.id}" has no metrics and measure queries`);
  }
  return defineServerModule({
    contract: reportsContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    requires: sources as unknown as readonly [],
    implement: (ctx) => {
      const { db } = ctx;
      const clientOf = (source: string): MetricsClient | OwnMetrics => {
        if (source === "app" && options.own) return options.own;
        const c = sources.find((s) => s.id === source);
        if (!c) throw new OperationError(400, `no metrics source "${source}"`);
        return (ctx.use as unknown as (c: AnyContract) => MetricsClient)(c);
      };
      const catalogOf = (client: MetricsClient | OwnMetrics, call: Caller, language: string) =>
        "queries" in client ? client.queries.metrics(call, { language }) : client.catalog(call, { language });
      const measureOf = (client: MetricsClient | OwnMetrics, call: Caller, input: { metric: string; from: string; to: string; by?: Bucket }) =>
        "queries" in client ? client.queries.measure(call, input) : client.measure(call, input);

      const toDto = (r: typeof reportsDashboard.$inferSelect): Dashboard => ({
        id: r.id,
        name: r.name,
        tiles: json<Tile[]>(r.tiles, []),
        updatedAt: iso(r.updatedAt),
      });
      const requireManage = async (call: Caller) => {
        if (!(await ctx.can(call, "reports:manage"))) throw new OperationError(403, "arranging dashboards needs reports:manage");
      };
      const measure = async (call: Caller, { source, metric, period, by }: { source: string; metric: string; period: Period; by?: Bucket }) => {
        const client = clientOf(source);
        const range = periodRange(period, todayIn(options.timeZone ?? "UTC", now()));
        const info = (await catalogOf(client, call, "en")).find((m) => m.key === metric);
        if (!info) throw new OperationError(400, `no metric "${metric}" in "${source}"`);
        const current = await measureOf(client, call, { metric, from: range.from, to: range.to, by: by ?? range.by });
        const previous = info.kind === "period" ? (await measureOf(client, call, { metric, ...range.previous })).total : null;
        return {
          from: range.from,
          to: range.to,
          total: current.total,
          previous,
          series: current.series,
          ...(current.currency ? { currency: current.currency } : {}),
        };
      };

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select().from(reportsDashboard).where(eq(reportsDashboard.updatedBy, userId)).all().length;
          return n ? { dashboardsLastChanged: n } : undefined;
        },
        erase: (_call, userId) => ({
          anonymized: db.update(reportsDashboard).set({ updatedBy: null }).where(eq(reportsDashboard.updatedBy, userId)).run().changes,
        }),
      });

      return {
        queries: {
          catalog: async (call, { language = "en" }) => {
            const all: CatalogItem[] = [];
            const named: [string, MetricsClient | OwnMetrics][] = sources.map((c) => [c.id, clientOf(c.id)]);
            if (options.own) named.unshift(["app", options.own]);
            for (const [source, client] of named) {
              // A source that fails is left out: the rest still show.
              const items = await Promise.resolve(catalogOf(client, call, language)).catch(() => []);
              all.push(...items.map((m) => ({ source, ...m })));
            }
            return all;
          },
          dashboards: (call) =>
            db
              .select()
              .from(reportsDashboard)
              .where(eq(reportsDashboard.orgId, orgOf(call)))
              .orderBy(asc(reportsDashboard.id))
              .all()
              .map(toDto),
          measure: (call, input) => measure(call, input),
          csv: async (call, { language = "en", ...input }) => {
            const m = await measure(call, input);
            const info = (await catalogOf(clientOf(input.source), call, language)).find((x) => x.key === input.metric)!;
            const rows = info.kind === "current" ? [{ cells: [m.to, m.total] }] : m.series.map((p) => ({ cells: [p.key, p.value] }));
            const text = toCsv({
              name: info.label,
              columns: [{ label: "Period" }, { label: m.currency ? `${info.label} (${m.currency})` : info.label, type: "number" }],
              rows,
            });
            return { filename: `${input.source}-${input.metric}-${m.from}-${m.to}.csv`, text };
          },
        },
        commands: {
          saveDashboard: async (call, { id, name, tiles }) => {
            await requireManage(call);
            if (new Set(tiles.map((t) => t.id)).size !== tiles.length) throw new OperationError(400, "two tiles have the same id");
            for (const t of tiles)
              if (t.source !== "app" && !sources.some((s) => s.id === t.source)) throw new OperationError(400, `no metrics source "${t.source}"`);
            const row = { name: name.trim(), tiles: JSON.stringify(tiles), updatedBy: call.userId, updatedAt: now() };
            let saved;
            if (id === undefined)
              saved = db
                .insert(reportsDashboard)
                .values({ orgId: orgOf(call), ...row })
                .returning()
                .get();
            else {
              saved = db
                .update(reportsDashboard)
                .set(row)
                .where(and(eq(reportsDashboard.id, id), eq(reportsDashboard.orgId, orgOf(call))))
                .returning()
                .get();
              if (!saved) throw new OperationError(404, "no such dashboard");
            }
            await ctx.emit(call, "changed", {});
            return toDto(saved);
          },
          removeDashboard: async (call, { id }) => {
            await requireManage(call);
            const removed = db
              .delete(reportsDashboard)
              .where(and(eq(reportsDashboard.id, id), eq(reportsDashboard.orgId, orgOf(call))))
              .run().changes;
            await ctx.emit(call, "changed", {});
            return { removed: removed > 0 };
          },
        },
      };
    },
  });
}
