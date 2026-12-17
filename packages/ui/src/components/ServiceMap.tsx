import { useMemo, type KeyboardEvent } from "react";
import { cn } from "../lib/cn.js";
import { formatDuration } from "./TraceWaterfall.js";

export interface MapNode {
  name: string;
  /** Something that sends no telemetry of its own (a database, an API): drawn dashed-free but muted. */
  external?: boolean;
  requests?: number;
  errors?: number;
  p95Ms?: number | null;
}
export interface MapEdge {
  from: string;
  to: string;
  calls: number;
  errors?: number;
  p95Ms?: number | null;
}

const NODE_W = 212;
const NODE_H = 52;
const GAP_X = 168;
const GAP_Y = 28;

/**
 * Columns by call depth: what nothing calls on the left, each node one column right of its furthest caller
 * (cycles cut), and within a column, nodes near their callers' rows.
 */
export function layoutMap(nodes: readonly MapNode[], edges: readonly MapEdge[]): { name: string; x: number; y: number; column: number }[] {
  const names = nodes.map((n) => n.name);
  const known = new Set(names);
  const callers = new Map<string, string[]>(names.map((n) => [n, []]));
  for (const e of edges) if (e.from !== e.to && known.has(e.from) && known.has(e.to)) callers.get(e.to)!.push(e.from);
  const column = new Map(names.map((n) => [n, 0]));
  // Longest path from the sources, relaxed at most once per node so a cycle can't run away.
  for (let round = 0; round < names.length; round++) {
    let moved = false;
    for (const n of names)
      for (const c of callers.get(n)!) {
        const next = Math.min(column.get(c)! + 1, names.length);
        if (next > column.get(n)!) {
          column.set(n, next);
          moved = true;
        }
      }
    if (!moved) break;
  }
  const columns: string[][] = [];
  for (const n of names) (columns[column.get(n)!] ??= []).push(n);
  const dense = columns.filter(Boolean);
  const row = new Map<string, number>();
  dense.forEach((col, ci) => {
    const order = (n: string) => {
      const rows = callers
        .get(n)!
        .map((c) => row.get(c))
        .filter((r): r is number => r !== undefined);
      return rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : ci === 0 ? 0 : Infinity;
    };
    col.sort((a, b) => order(a) - order(b) || a.localeCompare(b)).forEach((n, i) => row.set(n, i));
  });
  const tallest = Math.max(...dense.map((c) => c.length));
  return dense.flatMap((col, ci) =>
    col.map((name, i) => ({ name, column: ci, x: ci * (NODE_W + GAP_X), y: ((tallest - col.length) / 2 + i) * (NODE_H + GAP_Y) })),
  );
}

const LABELS = {
  map: "Service map",
  table: "Show as a table",
  from: "From",
  to: "To",
  calls: "Calls",
  failed: "Failed",
  requests: (n: number) => `${n.toLocaleString()} req`,
  errors: (n: number) => `${n.toLocaleString()} failed`,
  edge: (calls: number, errors: number) => `${calls.toLocaleString()} calls${errors ? ` · ${errors.toLocaleString()} failed` : ""}`,
};

/**
 * Who calls whom: services as boxes in columns by call depth, calls as arrows labelled with their count and
 * failures (failing arrows and services in the critical colour), externals (a database, an API) muted. Pick a
 * service with `onSelect` (click, or Enter on the focused box); the same numbers come as a table.
 */
export function ServiceMap({
  nodes,
  edges,
  onSelect,
  selected,
  labels = LABELS,
  className,
}: {
  nodes: readonly MapNode[];
  edges: readonly MapEdge[];
  onSelect?: (name: string) => void;
  selected?: string | undefined;
  labels?: typeof LABELS;
  className?: string;
}) {
  const placed = useMemo(() => layoutMap(nodes, edges), [nodes, edges]);
  const at = new Map(placed.map((p) => [p.name, p]));
  const byName = new Map(nodes.map((n) => [n.name, n]));
  const width = Math.max(...placed.map((p) => p.x + NODE_W), NODE_W) + 8;
  const height = Math.max(...placed.map((p) => p.y + NODE_H), NODE_H) + 8;
  const maxCalls = Math.max(1, ...edges.map((e) => e.calls));
  // Each call's curve, and its label only where it fits: failing calls first, then the busiest; a label never
  // touches a box or another label (the rest are in each arrow's hover title and the table).
  const curves = useMemo(() => {
    const boxes = placed.map((p) => ({ x0: p.x - 4, x1: p.x + NODE_W + 4, y0: p.y - 4, y1: p.y + NODE_H + 4 }));
    const taken: typeof boxes = [];
    const clear = (r: (typeof boxes)[number]) => ![...boxes, ...taken].some((b) => r.x0 < b.x1 && b.x0 < r.x1 && r.y0 < b.y1 && b.y0 < r.y1);
    const out = new Map<MapEdge, { d: string; lx: number; ly: number; label: string; shown: boolean }>();
    const byPriority = [...edges].sort((a, b) => Number((b.errors ?? 0) > 0) - Number((a.errors ?? 0) > 0) || b.calls - a.calls);
    for (const e of byPriority) {
      const a = at.get(e.from);
      const b = at.get(e.to);
      if (!a || !b || e.from === e.to) continue;
      const forward = b.column > a.column;
      const x1 = forward ? a.x + NODE_W : a.x + NODE_W / 2;
      const y1 = forward ? a.y + NODE_H / 2 : a.y + NODE_H;
      const x2 = forward ? b.x - 2 : b.x + NODE_W / 2;
      const y2 = forward ? b.y + NODE_H / 2 : b.y + NODE_H + 2;
      const bend = forward ? (x2 - x1) / 2 : 40;
      const d = forward ? `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}` : `M${x1},${y1} C${x1},${y1 + bend} ${x2},${y2 + bend} ${x2},${y2}`;
      const lx = (x1 + x2) / 2;
      const ly = forward ? (y1 + y2) / 2 - 5 : Math.max(y1, y2) + bend * 0.75 + 4;
      const label = labels.edge(e.calls, e.errors ?? 0);
      const half = (label.length * 6) / 2 + 2;
      const box = { x0: lx - half, x1: lx + half, y0: ly - 11, y1: ly + 4 };
      const shown = clear(box);
      if (shown) taken.push(box);
      out.set(e, { d, lx, ly, label, shown });
    }
    return out;
  }, [placed, edges, labels]);
  const pick = (name: string) => (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect?.(name);
    }
  };

  return (
    <figure className={cn("space-y-2", className)}>
      <div className="overflow-x-auto">
        <svg role="group" aria-label={labels.map} viewBox={`-4 -4 ${width} ${height}`} width={width} height={height} className="shrink-0 text-xs">
          <defs>
            <marker
              id="service-map-arrow"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="8"
              markerHeight="8"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path d="M0,0 L8,4 L0,8 z" fill="var(--muted-foreground)" />
            </marker>
            <marker
              id="service-map-arrow-failed"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="8"
              markerHeight="8"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path d="M0,0 L8,4 L0,8 z" fill="var(--chart-critical)" />
            </marker>
          </defs>
          {edges.map((e) => {
            const curve = curves.get(e);
            if (!curve) return null;
            const failed = (e.errors ?? 0) > 0;
            return (
              <g key={`${e.from}→${e.to}`} data-edge={`${e.from}→${e.to}`}>
                <title>{`${e.from} → ${e.to}: ${curve.label}${e.p95Ms != null ? ` · p95 ${formatDuration(e.p95Ms)}` : ""}`}</title>
                <path
                  d={curve.d}
                  fill="none"
                  stroke={failed ? "var(--chart-critical)" : "var(--muted-foreground)"}
                  strokeOpacity={failed ? 1 : 0.6}
                  strokeWidth={1.5 + 1.5 * Math.sqrt(e.calls / maxCalls)}
                  markerEnd={`url(#service-map-arrow${failed ? "-failed" : ""})`}
                />
                {/* A wider invisible stroke, so the arrow's title shows without landing on a 2px line. */}
                <path d={curve.d} fill="none" stroke="transparent" strokeWidth={12} />
                {curve.shown && (
                  <text
                    x={curve.lx}
                    y={curve.ly}
                    textAnchor="middle"
                    className="fill-muted-foreground tabular-nums"
                    stroke="var(--background)"
                    strokeWidth={4}
                    paintOrder="stroke"
                  >
                    {curve.label}
                  </text>
                )}
              </g>
            );
          })}
          {placed.map((p) => {
            const node = byName.get(p.name)!;
            const failed = (node.errors ?? 0) > 0;
            const stats = node.external
              ? ""
              : [labels.requests(node.requests ?? 0), failed ? labels.errors(node.errors!) : "", node.p95Ms != null ? `p95 ${formatDuration(node.p95Ms)}` : ""]
                  .filter(Boolean)
                  .join(" · ");
            return (
              <g
                key={p.name}
                transform={`translate(${p.x},${p.y})`}
                data-node={p.name}
                role={onSelect ? "button" : undefined}
                tabIndex={onSelect ? 0 : undefined}
                aria-label={`${p.name}${stats ? `: ${stats}` : ""}`}
                aria-pressed={onSelect ? selected === p.name : undefined}
                onClick={() => onSelect?.(p.name)}
                onKeyDown={pick(p.name)}
                className={cn("outline-none [&:focus-visible>rect]:stroke-ring", onSelect && "cursor-pointer")}
              >
                <title>{`${p.name}${stats ? `\n${stats}` : ""}`}</title>
                <rect
                  width={NODE_W}
                  height={NODE_H}
                  rx={8}
                  className={cn(node.external ? "fill-muted" : "fill-card", selected === p.name && "fill-accent")}
                  stroke={failed ? "var(--chart-critical)" : "var(--border)"}
                  strokeWidth={failed || selected === p.name ? 2 : 1}
                />
                <text x={12} y={stats ? 21 : NODE_H / 2 + 4} className={cn("text-sm font-medium", node.external ? "fill-muted-foreground" : "fill-foreground")}>
                  {p.name.length > 26 ? `${p.name.slice(0, 25)}…` : p.name}
                </text>
                {stats && (
                  <text x={12} y={39} className="fill-muted-foreground tabular-nums">
                    {stats}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">{labels.table}</summary>
        <table className="mt-1 tabular-nums">
          <thead>
            <tr>
              <th className="pr-4 text-left font-medium">{labels.from}</th>
              <th className="pr-4 text-left font-medium">{labels.to}</th>
              <th className="pr-4 text-right font-medium">{labels.calls}</th>
              <th className="pr-4 text-right font-medium">{labels.failed}</th>
              <th className="pr-4 text-right font-medium">p95</th>
            </tr>
          </thead>
          <tbody>
            {edges.map((e) => (
              <tr key={`${e.from}→${e.to}`}>
                <td className="pr-4">{e.from}</td>
                <td className="pr-4">{e.to}</td>
                <td className="pr-4 text-right">{e.calls.toLocaleString()}</td>
                <td className="pr-4 text-right">{(e.errors ?? 0).toLocaleString()}</td>
                <td className="pr-4 text-right">{e.p95Ms != null ? formatDuration(e.p95Ms) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
