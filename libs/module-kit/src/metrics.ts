/**
 * Metrics: a module that can count or sum something over time (hours
 * logged, amounts invoiced, bookings made) or say how much there is now
 * (what's outstanding, what waits for approval) declares two queries, and
 * dashboards (the `reports` module) show them. They run as the caller, so
 * nobody sees totals of records they couldn't see.
 *
 * ```ts
 * queries: { metrics: metricsQuery, measure: measureQuery }   // in the module's contract
 * const metrics = defineMetrics<Caller>({
 *   logged: { label: L("Hours logged", "Odpracované hodiny"), unit: "hours", points: (call, from, to) => [{ date, value }] },
 *   waiting: { label: L("Waiting", "Čeká"), unit: "count", current: (call) => 3 },
 * });
 * queries: { metrics: metrics.catalog, measure: metrics.measure }  // in its server
 * ```
 */
import { z } from "zod";
import { say, type Label } from "./automation.js";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const METRIC_UNITS = ["count", "money", "hours", "percent"] as const;
export type MetricUnit = (typeof METRIC_UNITS)[number];
export const BUCKETS = ["day", "week", "month"] as const;
export type Bucket = (typeof BUCKETS)[number];

export const metricInfo = z.object({
  key: z.string(),
  label: z.string(),
  unit: z.enum(METRIC_UNITS),
  /** `period`: a total over dates, with a series; `current`: how much there is now (no period, no series). */
  kind: z.enum(["period", "current"]),
  help: z.string().optional(),
});
export type MetricInfo = z.infer<typeof metricInfo>;

/** The `metrics` query: what the module can measure, in a language. */
export const metricsQuery = { input: z.object({ language: z.string().optional() }), output: z.array(metricInfo), vault: false as const };

export const measureInput = z.object({
  metric: z.string(),
  /** The period (both days included); ignored by `current` metrics. */
  from: isoDate,
  to: isoDate,
  /** A series by day, week (starting Monday) or month, besides the total. */
  by: z.enum(BUCKETS).optional(),
});
export const measureOutput = z.object({
  total: z.number(),
  /** Every bucket of the period in order, empty ones as 0: `2026-12-07` (day, week) or `2026-12` (month). */
  series: z.array(z.object({ key: z.string(), value: z.number() })),
  /** For `money`: the currency the amounts are in. */
  currency: z.string().optional(),
});
export type Measure = z.infer<typeof measureOutput>;

/** The `measure` query: one metric's total (and series) for a period. */
export const measureQuery = { input: measureInput, output: measureOutput, vault: false as const };

export interface Point {
  /** `YYYY-MM-DD`. */
  date: string;
  value: number;
}

interface MetricBase<C> {
  label: Label;
  unit: MetricUnit;
  help?: Label;
  /** For `money`: the currency, per caller (their org's). */
  currency?: (call: C) => string | Promise<string>;
}
export type MetricSpec<C> = MetricBase<C> &
  (
    | {
        /** Values on dates within the period (both days included); summed into the total and the buckets. */
        points: (call: C, from: string, to: string) => readonly Point[] | Promise<readonly Point[]>;
      }
    | { current: (call: C) => number | Promise<number> }
  );

const DAY = 86_400_000;
const ms = (date: string) => Date.parse(`${date}T00:00:00Z`);
const day = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The bucket a date falls in. */
export function bucketOf(date: string, by: Bucket): string {
  if (by === "day") return date;
  if (by === "month") return date.slice(0, 7);
  const t = ms(date);
  return day(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY);
}

/** Every bucket from `from` to `to`, in order. */
export function bucketsBetween(from: string, to: string, by: Bucket): string[] {
  const out: string[] = [];
  for (let t = ms(from); t <= ms(to); t += DAY) {
    const key = bucketOf(day(t), by);
    if (out.at(-1) !== key) out.push(key);
  }
  return out;
}

/** Rounds away float noise (0.1 + 0.2). */
const tidy = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * The `metrics` and `measure` handlers from the module's metrics. Pass
 * `error` to fail bad requests with the host's error (module-host's
 * `OperationError(400, …)`), so callers get a 400.
 */
export function defineMetrics<C>(
  metrics: Readonly<Record<string, MetricSpec<C>>>,
  { error = (m: string) => new MetricError(m) }: { error?: (message: string) => Error } = {},
) {
  return {
    keys: Object.keys(metrics),
    catalog: (_call: C, { language = "en" }: { language?: string }): MetricInfo[] =>
      Object.entries(metrics).map(([key, m]) => ({
        key,
        label: say(m.label, language),
        unit: m.unit,
        kind: "points" in m ? "period" : "current",
        ...(m.help ? { help: say(m.help, language) } : {}),
      })),
    measure: async (call: C, { metric, from, to, by }: z.infer<typeof measureInput>): Promise<Measure> => {
      const m = metrics[metric];
      if (!m) throw error(`no metric "${metric}"`);
      const currency = m.currency ? { currency: await m.currency(call) } : {};
      if (!("points" in m)) return { total: tidy(await m.current(call)), series: [], ...currency };
      if (ms(to) < ms(from)) throw error("`to` is before `from`");
      if ((ms(to) - ms(from)) / DAY > 731) throw error("at most two years at a time");
      const points = (await m.points(call, from, to)).filter((p) => p.date >= from && p.date <= to);
      const total = tidy(points.reduce((n, p) => n + p.value, 0));
      if (!by) return { total, series: [], ...currency };
      const sums = new Map(bucketsBetween(from, to, by).map((k) => [k, 0]));
      for (const p of points) {
        const k = bucketOf(p.date, by);
        sums.set(k, (sums.get(k) ?? 0) + p.value);
      }
      return { total, series: [...sums].map(([key, value]) => ({ key, value: tidy(value) })), ...currency };
    },
  };
}

/** A bad metric request (unknown metric, bad period), unless `defineMetrics` is given its own `error`. */
export class MetricError extends Error {}
