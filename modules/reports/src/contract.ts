import { component, defineContract } from "@hakeee/module-host";
import { BUCKETS, METRIC_UNITS } from "@hakeee/module-kit/metrics";
import { z } from "zod";

export const PERIODS = ["7d", "30d", "thisWeek", "thisMonth", "lastMonth", "thisQuarter", "thisYear", "12m"] as const;
export type Period = (typeof PERIODS)[number];
export const CHARTS = ["number", "bars"] as const;

/** One tile on a dashboard: a metric of a module (`source`, its contract id; `app` for the app's own) over a period. */
export const tile = z.object({
  id: z.string().min(1).max(40),
  source: z.string().min(1).max(60),
  metric: z.string().min(1).max(60),
  period: z.enum(PERIODS),
  chart: z.enum(CHARTS),
  /** The series' buckets for `bars`; default by the period (days, or months for a year). */
  by: z.enum(BUCKETS).optional(),
  /** Instead of the metric's name. */
  title: z.string().max(80).optional(),
});
export type Tile = z.infer<typeof tile>;

export const dashboardDto = z.object({ id: z.number(), name: z.string(), tiles: z.array(tile), updatedAt: z.string() });
export type Dashboard = z.infer<typeof dashboardDto>;

export const catalogItem = z.object({
  source: z.string(),
  key: z.string(),
  label: z.string(),
  unit: z.enum(METRIC_UNITS),
  kind: z.enum(["period", "current"]),
  help: z.string().optional(),
});
export type CatalogItem = z.infer<typeof catalogItem>;

export const measured = z.object({
  /** The period's days, both included (the same for `current` metrics, which ignore it). */
  from: z.string(),
  to: z.string(),
  total: z.number(),
  /** The same span just before, for a change; null for `current` metrics. */
  previous: z.number().nullable(),
  series: z.array(z.object({ key: z.string(), value: z.number() })),
  currency: z.string().optional(),
});
export type Measured = z.infer<typeof measured>;

const measureInput = z.object({ source: z.string(), metric: z.string(), period: z.enum(PERIODS), by: z.enum(BUCKETS).optional() });

/** Props of a single metric, for any page (a home screen, a project). */
export interface MetricTileProps {
  source: string;
  metric: string;
  /** Default `30d`. */
  period?: Period;
  /** Default `number`. */
  chart?: (typeof CHARTS)[number];
  title?: string;
}

/**
 * Reports: dashboards per org, each a list of tiles naming a module's metric
 * (the modules' `metrics` and `measure` queries, `@hakeee/module-kit/metrics`)
 * over a period. Every tile is measured as the person looking, so totals only
 * count what they may see. `reports:manage` arranges the dashboards.
 */
export const reportsContract = defineContract({
  id: "reports",
  version: 1,
  actions: ["manage"],
  queries: {
    /** Every metric the sources offer, in a language. */
    catalog: { input: z.object({ language: z.string().optional() }), output: z.array(catalogItem), vault: false },
    dashboards: { input: z.object({}), output: z.array(dashboardDto), vault: false },
    /** One metric over a period, with the span before it. */
    measure: { input: measureInput, output: measured, vault: false },
    /** A metric's series as CSV. */
    csv: { input: measureInput.extend({ language: z.string().optional() }), output: z.object({ filename: z.string(), text: z.string() }), vault: false },
  },
  commands: {
    saveDashboard: {
      input: z.object({ id: z.number().optional(), name: z.string().trim().min(1).max(80), tiles: z.array(tile).max(40) }),
      output: dashboardDto,
      vault: false,
    },
    removeDashboard: { input: z.object({ id: z.number() }), output: z.object({ removed: z.boolean() }), vault: false },
  },
  pages: {
    dashboards: { path: "/reports", params: z.object({}) },
  },
  components: {
    MetricTile: component<MetricTileProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["dashboards"] },
  },
});
