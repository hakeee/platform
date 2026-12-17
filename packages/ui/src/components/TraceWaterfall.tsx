import { useMemo, useState, type ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { autoSwatch, swatchVar } from "./Swatch.js";

/** One span as the waterfall needs it. Times are milliseconds since the epoch (fractions allowed). */
export interface WaterfallSpan {
  spanId: string;
  /** Empty or absent for a root, or for a span whose parent isn't in this trace. */
  parentSpanId?: string;
  name: string;
  /** Who ran it (a service), shown before the name and used for the bar's colour. */
  service?: string;
  startMs: number;
  durationMs: number;
  /** `error` draws the bar red and marks the row. */
  status?: "ok" | "error" | "unset";
}

export interface WaterfallRow<S extends WaterfallSpan = WaterfallSpan> {
  span: S;
  depth: number;
  /** Where the bar starts and how wide it is, as fractions of the trace (0..1). */
  offset: number;
  width: number;
}

/**
 * Rows in tree order: each span after its parent, siblings by start time, indented by depth.
 * A span whose parent isn't in the list starts a tree of its own at depth 0.
 */
export function waterfallRows<S extends WaterfallSpan>(spans: readonly S[]): { rows: WaterfallRow<S>[]; startMs: number; durationMs: number } {
  if (spans.length === 0) return { rows: [], startMs: 0, durationMs: 0 };
  const startMs = Math.min(...spans.map((s) => s.startMs));
  const endMs = Math.max(...spans.map((s) => s.startMs + s.durationMs));
  const durationMs = Math.max(endMs - startMs, 0.001);
  const ids = new Set(spans.map((s) => s.spanId));
  const children = new Map<string, S[]>();
  for (const s of spans) {
    const parent = s.parentSpanId && ids.has(s.parentSpanId) && s.parentSpanId !== s.spanId ? s.parentSpanId : "";
    children.set(parent, [...(children.get(parent) ?? []), s]);
  }
  const rows: WaterfallRow<S>[] = [];
  const seen = new Set<string>();
  const visit = (parent: string, depth: number) => {
    for (const span of [...(children.get(parent) ?? [])].sort((a, b) => a.startMs - b.startMs)) {
      if (seen.has(span.spanId)) continue; // a cycle in bad data must not loop
      seen.add(span.spanId);
      rows.push({ span, depth, offset: (span.startMs - startMs) / durationMs, width: Math.max(span.durationMs / durationMs, 0.002) });
      visit(span.spanId, depth + 1);
    }
  };
  visit("", 0);
  return { rows, startMs, durationMs };
}

/** `0.42 ms`, `12.3 ms`, `1.25 s`. */
export function formatDuration(ms: number): string {
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  if (ms < 100) return `${ms.toFixed(1)} ms`;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

/** A swatch per service, the same for a name every time. */
function colourOf(service: string | undefined): string {
  let hash = 0;
  for (const ch of service ?? "") hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return swatchVar(autoSwatch(hash));
}

const LABELS = { trace: "Trace", spans: (n: number) => `${n} spans`, empty: "No spans.", fold: "Fold", unfold: "Unfold" };

/**
 * A trace as a waterfall: one row per span, indented under its parent, with a bar placed on
 * the trace's timeline. Rows can be folded (a span's descendants) and picked (`onSelect`,
 * e.g. to open the span's details beside it). Works for a trace of a few thousand spans.
 */
export function TraceWaterfall<S extends WaterfallSpan>({
  spans,
  selectedId,
  onSelect,
  detail,
  labels = LABELS,
  className,
}: {
  spans: readonly S[];
  selectedId?: string | undefined;
  onSelect?: (span: S) => void;
  /** Extra text after a row's name (an outcome, a status code). */
  detail?: (span: S) => ReactNode;
  labels?: typeof LABELS;
  className?: string;
}) {
  const { rows, durationMs } = useMemo(() => waterfallRows(spans), [spans]);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const hasChildren = useMemo(() => new Set(spans.map((s) => s.parentSpanId).filter(Boolean)), [spans]);

  const visible: WaterfallRow<S>[] = [];
  let hideBelow = Infinity;
  for (const row of rows) {
    if (row.depth > hideBelow) continue;
    hideBelow = folded.has(row.span.spanId) ? row.depth : Infinity;
    visible.push(row);
  }
  const toggle = (id: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  if (rows.length === 0) return <p className={cn("text-sm text-muted-foreground", className)}>{labels.empty}</p>;
  return (
    <div className={cn("overflow-hidden rounded-lg border border-border text-sm", className)} role="tree" aria-label={labels.trace}>
      <div className="flex border-b border-border bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
        <span className="w-2/5 shrink-0">{labels.spans(rows.length)}</span>
        <span className="flex-1 text-right tabular-nums">{formatDuration(durationMs)}</span>
      </div>
      {visible.map(({ span, depth, offset, width }) => {
        const error = span.status === "error";
        const selected = span.spanId === selectedId;
        const parent = hasChildren.has(span.spanId);
        return (
          <div
            key={span.spanId}
            role="treeitem"
            aria-level={depth + 1}
            aria-selected={selected}
            aria-expanded={parent ? !folded.has(span.spanId) : undefined}
            data-error={error || undefined}
            onClick={() => onSelect?.(span)}
            className={cn("flex cursor-default items-center gap-2 px-2 py-0.5 hover:bg-muted/50", selected && "bg-accent", onSelect && "cursor-pointer")}
          >
            <div className="flex w-2/5 min-w-0 shrink-0 items-center gap-1" style={{ paddingLeft: `${Math.min(depth, 24) * 0.75}rem` }}>
              {parent ? (
                <button
                  type="button"
                  aria-label={folded.has(span.spanId) ? labels.unfold : labels.fold}
                  className="w-4 shrink-0 text-muted-foreground"
                  onClick={(event) => {
                    event.stopPropagation();
                    toggle(span.spanId);
                  }}
                >
                  {folded.has(span.spanId) ? "▸" : "▾"}
                </button>
              ) : (
                <span className="w-4 shrink-0" />
              )}
              <span className={cn("truncate", error && "text-destructive")} title={`${span.service ? `${span.service} · ` : ""}${span.name}`}>
                {span.service && <span className="text-muted-foreground">{span.service} · </span>}
                {span.name}
              </span>
              {detail && <span className="shrink-0 text-xs text-muted-foreground">{detail(span)}</span>}
            </div>
            <div className="relative h-4 flex-1">
              <div
                className="absolute top-0.5 h-3 rounded-sm"
                style={{ left: `${offset * 100}%`, width: `${width * 100}%`, background: error ? "var(--destructive)" : colourOf(span.service) }}
              />
              <span
                className="absolute top-0 whitespace-nowrap text-[0.7rem] leading-4 text-muted-foreground tabular-nums"
                style={offset + width > 0.8 ? { right: `${(1 - offset) * 100 + 0.5}%` } : { left: `${(offset + width) * 100 + 0.5}%` }}
              >
                {formatDuration(span.durationMs)}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
