import { cn } from "../lib/cn.js";

/**
 * A small trend line for a table row or a stat tile: one series, no axis, a 10% wash under a
 * 2px line and a dot on the latest value. The colour is the text colour (`className`, default
 * the chart's series hue). Hovering a point names its value (`titleOf`); `label` says what it
 * shows for screen readers, so keep the numbers readable elsewhere too (the row, the tile).
 */
export function Sparkline({
  values,
  label,
  titleOf = (value) => value.toLocaleString(),
  width = 96,
  height = 24,
  className,
}: {
  values: readonly number[];
  label: string;
  /** A point's hover text, e.g. `12 requests at 14:05`. */
  titleOf?: (value: number, index: number) => string;
  width?: number;
  height?: number;
  className?: string;
}) {
  const r = 3;
  const max = Math.max(0, ...values);
  const x = (i: number) => (values.length < 2 ? width / 2 : r + (i / (values.length - 1)) * (width - 2 * r));
  const y = (v: number) => height - r - (max > 0 ? (v / max) * (height - 2 * r) : 0);
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  const last = values.length - 1;
  return (
    <svg
      role="img"
      aria-label={label}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn("overflow-visible text-chart-1", className)}
    >
      {values.length > 1 && (
        <>
          <path d={`M${x(0)},${height} L${points.join(" L")} L${x(last)},${height} Z`} fill="currentColor" opacity={0.1} />
          <polyline points={points.join(" ")} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        </>
      )}
      {last >= 0 && <circle cx={x(last)} cy={y(values[last]!)} r={r} fill="currentColor" stroke="var(--background)" strokeWidth={2} />}
      {values.map((v, i) => (
        <rect key={i} x={x(i) - width / values.length / 2} y={0} width={width / values.length} height={height} fill="transparent">
          <title>{titleOf(v, i)}</title>
        </rect>
      ))}
    </svg>
  );
}
