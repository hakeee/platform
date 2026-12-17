import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { cn } from "../lib/cn.js";

/** One stacked series: `color` is a CSS colour, best a chart token (`var(--chart-1)`, `var(--chart-critical)`). */
export interface ChartSeries {
  key: string;
  label: string;
  color: string;
}

/** A time bucket: where it starts (ms since the epoch) and each series' value in it. */
export interface TimeBucket {
  start: number;
  values: Readonly<Record<string, number>>;
}

const LABELS = { table: "Show as a table", time: "Time" };

/** The smallest 1, 2, 2.5 or 5 × 10ⁿ at or above `n`: a clean top for the axis. */
export function niceCeil(n: number): number {
  if (!(n > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(n));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= n) return m * p;
  return 10 * p;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** `14:05` within a day, `17 Dec` for daily buckets, `17 Dec 14:00` when a range crosses days. */
export function formatBucketTime(ms: number, stepMs: number, spanMs: number): string {
  const d = new Date(ms);
  const day = d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  if (stepMs >= 86_400_000) return day;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}${stepMs < 60_000 ? `:${pad(d.getSeconds())}` : ""}`;
  return spanMs > 86_400_000 ? `${day} ${time}` : time;
}

/**
 * Values over time as stacked columns, one per bucket (a histogram of matches, requests and
 * errors): a legend for two or more series, an axis with clean ticks, hairline grid, a tooltip
 * per column on hover and on focus (arrow keys move it), the same numbers as a table, and
 * `onSelect` for a picked column (e.g. to zoom into it). `stale` dims it while new data loads,
 * so a refetch keeps the frame.
 */
export function TimeSeriesChart({
  series,
  buckets,
  stepMs,
  height = 128,
  formatValue = (n) => n.toLocaleString(),
  formatTime,
  onSelect,
  stale = false,
  labels = LABELS,
  className,
  "aria-label": ariaLabel,
}: {
  series: readonly ChartSeries[];
  buckets: readonly TimeBucket[];
  stepMs: number;
  /** The plot's height in pixels (the axis labels come on top of it). */
  height?: number;
  formatValue?: (n: number) => string;
  formatTime?: (ms: number) => string;
  onSelect?: (bucket: TimeBucket) => void;
  stale?: boolean;
  labels?: typeof LABELS;
  className?: string;
  "aria-label"?: string;
}) {
  const id = useId();
  const [active, setActive] = useState<number>();
  const spanMs = buckets.length ? buckets[buckets.length - 1]!.start + stepMs - buckets[0]!.start : 0;
  const timeOf = formatTime ?? ((ms: number) => formatBucketTime(ms, stepMs, spanMs));
  const totals = useMemo(() => buckets.map((b) => series.reduce((sum, s) => sum + (b.values[s.key] ?? 0), 0)), [buckets, series]);
  const top = niceCeil(Math.max(0, ...totals));
  const ticks = top / 2 === Math.round(top / 2) ? [0, top / 2, top] : [0, top];
  const n = buckets.length;
  const xLabels = n === 0 ? [] : [...new Set([0, Math.round((n - 1) / 4), Math.round((n - 1) / 2), Math.round((3 * (n - 1)) / 4), n - 1])];

  const onKey = (event: KeyboardEvent) => {
    if (n === 0) return;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const step = event.key === "ArrowRight" ? 1 : -1;
      setActive((i) => Math.min(n - 1, Math.max(0, (i ?? (step > 0 ? -1 : n)) + step)));
    } else if ((event.key === "Enter" || event.key === " ") && active !== undefined && onSelect) {
      event.preventDefault();
      onSelect(buckets[active]!);
    }
  };

  const tip = active !== undefined ? buckets[active] : undefined;
  return (
    <figure className={cn("space-y-2 text-xs", className)}>
      {series.length > 1 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground" aria-hidden>
          {series.map((s) => (
            <li key={s.key} className="flex items-center gap-1.5">
              <span className="inline-block size-2.5 rounded-[2px]" style={{ background: s.color }} />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <div className="relative w-10 shrink-0 text-right text-muted-foreground tabular-nums" style={{ height }} aria-hidden>
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 leading-none" style={{ bottom: `${(t / top) * 100}%`, transform: "translateY(50%)" }}>
              {formatValue(t)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div
            role="img"
            aria-label={ariaLabel}
            aria-describedby={`${id}-table`}
            tabIndex={0}
            onKeyDown={onKey}
            onMouseLeave={() => setActive(undefined)}
            onBlur={() => setActive(undefined)}
            className={cn("relative outline-none focus-visible:ring-2 focus-visible:ring-ring", stale && "opacity-50 transition-opacity")}
            style={{ height }}
          >
            {ticks.map((t) => (
              <div key={t} className="absolute inset-x-0 border-t border-border" style={{ bottom: `${(t / top) * 100}%` }} aria-hidden />
            ))}
            <div className="absolute inset-0 flex gap-[2px]">
              {buckets.map((bucket, i) => {
                let below = 0;
                const shown = series.filter((s) => (bucket.values[s.key] ?? 0) > 0);
                return (
                  <div
                    key={bucket.start}
                    data-bucket={i}
                    className={cn("relative flex h-full min-w-0 flex-1 justify-center", active === i && "bg-muted/70", onSelect && "cursor-pointer")}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => onSelect?.(bucket)}
                  >
                    <div className="relative h-full w-full max-w-6">
                      {shown.map((s, j) => {
                        const value = bucket.values[s.key]!;
                        const gap = j > 0 ? 2 : 0;
                        const style = {
                          background: s.color,
                          bottom: `calc(${(below / top) * 100}% + ${gap}px)`,
                          height: `max(1px, calc(${(value / top) * 100}% - ${gap}px))`,
                        };
                        below += value;
                        return <div key={s.key} className={cn("absolute inset-x-0", j === shown.length - 1 && "rounded-t-[4px]")} style={style} />;
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            {tip && (
              <div
                role="tooltip"
                className="pointer-events-none absolute bottom-full z-10 mb-2 min-w-32 rounded-md border border-border bg-popover px-2.5 py-1.5 text-popover-foreground shadow-md"
                style={{
                  left: `${((active! + 0.5) / n) * 100}%`,
                  transform: active! < n * 0.15 ? "translateX(-1rem)" : active! > n * 0.85 ? "translateX(calc(-100% + 1rem))" : "translateX(-50%)",
                }}
              >
                <p className="mb-1 text-muted-foreground">
                  {timeOf(tip.start)} – {timeOf(tip.start + stepMs)}
                </p>
                {series.map((s) => (
                  <p key={s.key} className="flex items-center gap-2">
                    <span className="inline-block h-0.5 w-3 rounded-full" style={{ background: s.color }} />
                    <span className="font-semibold tabular-nums">{formatValue(tip.values[s.key] ?? 0)}</span>
                    <span className="text-muted-foreground">{s.label}</span>
                  </p>
                ))}
              </div>
            )}
          </div>
          <div className="relative mt-1 h-4 text-muted-foreground tabular-nums" aria-hidden>
            {xLabels.map((i) => (
              <span
                key={i}
                className="absolute whitespace-nowrap"
                style={{
                  left: `${((i + 0.5) / n) * 100}%`,
                  transform: i === 0 ? "translateX(-0.5rem)" : i === n - 1 ? "translateX(calc(-100% + 0.5rem))" : "translateX(-50%)",
                }}
              >
                {timeOf(buckets[i]!.start)}
              </span>
            ))}
          </div>
        </div>
      </div>
      <details className="text-muted-foreground">
        <summary className="cursor-pointer">{labels.table}</summary>
        <table id={`${id}-table`} className="mt-1 tabular-nums">
          <thead>
            <tr>
              <th className="pr-4 text-left font-medium">{labels.time}</th>
              {series.map((s) => (
                <th key={s.key} className="pr-4 text-right font-medium">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {buckets.map((b) => (
              <tr key={b.start}>
                <td className="pr-4">{timeOf(b.start)}</td>
                {series.map((s) => (
                  <td key={s.key} className="pr-4 text-right">
                    {formatValue(b.values[s.key] ?? 0)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
