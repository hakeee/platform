import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { addDays, formatDate, startOfWeek, todayIso } from "../lib/format.js";
import { Button } from "./Button.js";

/** Weeks off and other gaps: hatched in the border colour, so they read as gaps in every theme. */
export const HATCH = "repeating-linear-gradient(135deg, var(--border) 0 2px, transparent 2px 6px)";

export type TimelineUnit = "week" | "day";

/** A period inside a bar: `on` is filled (a session, with an optional number), `off` hatched (a week off). */
export interface TimelineMark {
  date: string;
  kind?: "on" | "off";
  text?: ReactNode;
}

export interface TimelineBar {
  id: string | number;
  /** ISO dates, inclusive. */
  start: string;
  end: string;
  /** The fill (a CSS colour, e.g. `swatchVar("teal")` or `stripes(...)`); default the primary colour. */
  color?: string | null;
  /** Text colour on the fill; default the swatch foreground (white). */
  foreground?: string;
  /** Text inside a solid bar (without `marks`). */
  text?: ReactNode;
  /** A small tag over the bar's first visible period, e.g. "12/15" places taken. */
  tag?: ReactNode;
  tagTone?: "muted" | "warning" | "destructive";
  /**
   * Per-period marks: with them, only `on` periods are filled, `off` ones
   * hatched and the rest outlined (a term with sessions and weeks off).
   * Without them the bar is solid from start to end (a task, a project).
   */
  marks?: readonly TimelineMark[];
  /** Faded, e.g. done or cancelled. */
  muted?: boolean;
  /** Tooltip with the bar's details. */
  title?: string;
  onClick?(): void;
  href?: string;
}

export interface TimelineRow {
  id: string | number;
  label: ReactNode;
  /** Under the label: a count, a link to plan the next one. */
  detail?: ReactNode;
  bars: readonly TimelineBar[];
}

const DAY = 86_400_000;
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** Bars on lanes so overlapping ones don't cover each other: each goes on the first lane free by its start. */
function lanesOf(bars: readonly TimelineBar[], column: (iso: string) => number): Map<TimelineBar["id"], number> {
  const ends: number[] = [];
  const out = new Map<TimelineBar["id"], number>();
  for (const bar of [...bars].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))) {
    let lane = ends.findIndex((end) => end < column(bar.start));
    if (lane < 0) lane = ends.length;
    ends[lane] = column(bar.end);
    out.set(bar.id, lane);
  }
  return out;
}

/**
 * Rows of bars over weeks or days: course terms with their sessions and
 * weeks off, projects and their tasks, people's absences. A column per week
 * (or day), months above, today highlighted, and earlier / today / later.
 * Overlapping bars in a row stack into lanes. Scrolls sideways on phones; the
 * row labels stay put.
 */
export function Timeline({
  rows,
  unit = "week",
  columns = unit === "week" ? 26 : 42,
  start,
  onStartChange,
  step,
  before = unit === "week" ? 4 : 7,
  locale,
  title,
  actions,
  legend,
  emptyText = "Nothing to show.",
  labels = { earlier: "Earlier", later: "Later", today: "Today" },
  className,
}: {
  rows: readonly TimelineRow[];
  unit?: TimelineUnit;
  /** How many weeks (or days) show at once. */
  columns?: number;
  /** The first column's date (controlled); without it the timeline keeps its own, starting `before` periods ago. */
  start?: string;
  onStartChange?(start: string): void;
  /** How far earlier / later move, in periods. Default half of `columns`. */
  step?: number;
  before?: number;
  locale?: string;
  title?: ReactNode;
  /** Next to the navigation, e.g. a "Plan" button. */
  actions?: ReactNode;
  /** Under the grid: what the colours and hatching mean. */
  legend?: ReactNode;
  emptyText?: ReactNode;
  labels?: { earlier: string; later: string; today: string };
  className?: string;
}) {
  const today = todayIso();
  const align = (iso: string) => (unit === "week" ? startOfWeek(iso) : iso);
  const periodDays = unit === "week" ? 7 : 1;
  const home = addDays(align(today), -periodDays * before);
  const [own, setOwn] = useState(home);
  const first = align(start ?? own);
  const move = (next: string) => (onStartChange ? onStartChange(next) : setOwn(next));
  const jump = step ?? Math.max(1, Math.floor(columns / 2));

  const periods = Array.from({ length: columns }, (_, i) => addDays(first, periodDays * i));
  const last = addDays(periods.at(-1)!, periodDays - 1);
  const column = (iso: string) => Math.floor(days(first, align(iso)) / periodDays);
  const todayColumn = column(today);

  // Month labels: one per run of periods starting in the same month.
  const months: { label: string; span: number }[] = [];
  for (const [i, p] of periods.entries()) {
    const startsMonth = i === 0 || p.slice(0, 7) !== periods[i - 1]!.slice(0, 7);
    if (startsMonth) months.push({ label: formatDate(p, { month: "short", ...(i === 0 || p.slice(5, 7) === "01" ? { year: "2-digit" } : {}) }, locale), span: 1 });
    else months.at(-1)!.span++;
  }
  const cell = unit === "week" ? "minmax(1.75rem, 1fr)" : "minmax(1.5rem, 1fr)";
  const weekend = (p: string) => unit === "day" && [0, 6].includes(new Date(`${p}T00:00:00Z`).getUTCDay());

  return (
    <section className={cn("flex flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center gap-2">
        {title && <h2 className="mr-auto font-semibold">{title}</h2>}
        <Button variant="secondary" size="icon" aria-label={labels.earlier} onClick={() => move(addDays(first, -periodDays * jump))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button variant="secondary" size="sm" disabled={first === home} onClick={() => move(home)}>
          {labels.today}
        </Button>
        <Button variant="secondary" size="icon" aria-label={labels.later} onClick={() => move(addDays(first, periodDays * jump))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
        {actions}
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <div className="grid w-max min-w-full text-xs" style={{ gridTemplateColumns: `minmax(8rem, 11rem) repeat(${columns}, ${cell})` }}>
          <div className="sticky left-0 z-10 row-span-2 border-b border-border bg-card" />
          {months.map((m, i) => (
            <div key={i} className="truncate border-b border-l border-border px-1 pt-1.5 font-medium" style={{ gridColumn: `span ${m.span}` }}>
              {m.label}
            </div>
          ))}
          {periods.map((p, i) => (
            <div key={p} className={cn("border-b border-border pb-1 text-center tabular-nums text-muted-foreground", weekend(p) && "bg-muted/50", i === todayColumn && "bg-primary/10 font-semibold text-primary")}>
              {Number(p.slice(8, 10))}
            </div>
          ))}

          {rows.length === 0 && (
            <div className="px-3 py-6 text-center text-sm text-muted-foreground" style={{ gridColumn: `1 / span ${columns + 1}` }}>
              {emptyText}
            </div>
          )}
          {rows.map((row) => {
            const visible = row.bars.filter((b) => b.end >= first && b.start <= last);
            const lanes = lanesOf(visible, column);
            const laneCount = Math.max(1, ...[...lanes.values()].map((l) => l + 1));
            return (
              <div key={row.id} className="contents" data-timeline-row={row.id}>
                <div className="sticky left-0 z-10 flex flex-col justify-center gap-0.5 border-b border-border bg-card px-3 py-2">
                  <span className="truncate text-sm font-medium">{row.label}</span>
                  {row.detail && <span className="text-muted-foreground">{row.detail}</span>}
                </div>
                <div className="relative grid border-b border-border" style={{ gridColumn: `span ${columns}`, gridTemplateColumns: `repeat(${columns}, ${cell})` }}>
                  {periods.map((p, i) =>
                    weekend(p) || i === todayColumn ? (
                      <div key={p} className={cn("pointer-events-none", i === todayColumn ? "bg-primary/10" : "bg-muted/50")} style={{ gridColumn: i + 1, gridRow: `1 / span ${laneCount}` }} />
                    ) : null,
                  )}
                  {visible.map((bar) => (
                    <Bar key={bar.id} bar={bar} lane={lanes.get(bar.id) ?? 0} column={column} columns={columns} />
                  ))}
                  {visible.length === 0 && <div className="h-11" style={{ gridColumn: `1 / span ${columns}` }} />}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {legend && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">{legend}</div>}
    </section>
  );
}

/** A legend entry: a small sample and what it means. `sample` is a CSS background. */
export function TimelineLegendItem({ sample, children }: { sample: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="h-3 w-3 rounded-sm border border-border" style={{ background: sample }} />
      {children}
    </span>
  );
}

function Bar({ bar, lane, column, columns }: { bar: TimelineBar; lane: number; column(iso: string): number; columns: number }) {
  const start = column(bar.start);
  const end = column(bar.end);
  const from = Math.max(start, 0);
  const to = Math.min(end, columns - 1);
  if (to < from) return null;
  const fill = bar.color ?? "var(--primary)";
  const foreground = bar.foreground ?? (bar.color ? "var(--swatch-foreground, white)" : "var(--primary-foreground)");
  const marks = bar.marks && new Map(bar.marks.map((m) => [column(m.date), m]));
  const tone = bar.tagTone === "destructive" ? "text-destructive" : bar.tagTone === "warning" ? "text-warning" : "text-muted-foreground";

  const body = (
    <>
      {marks ? (
        Array.from({ length: to - from + 1 }, (_, i) => {
          const col = from + i;
          const mark = marks.get(col);
          const on = mark && (mark.kind ?? "on") === "on";
          const off = mark?.kind === "off";
          return (
            <span
              key={col}
              className={cn(
                "flex h-8 flex-1 items-center justify-center text-[10px] font-medium tabular-nums group-hover:brightness-110",
                !on && "border-y border-border text-muted-foreground",
                col === start && "rounded-l-md",
                col === end && "rounded-r-md",
                !on && col === start && "border-l",
                !on && col === end && "border-r",
              )}
              style={on ? { background: fill, color: foreground } : off ? { background: HATCH } : undefined}
            >
              {mark?.text}
            </span>
          );
        })
      ) : (
        <span
          className={cn("flex h-8 min-w-0 flex-1 items-center truncate px-2 text-[11px] font-medium group-hover:brightness-110", start >= 0 && "rounded-l-md", end <= columns - 1 && "rounded-r-md")}
          style={{ background: fill, color: foreground }}
        >
          <span className="truncate">{bar.text}</span>
        </span>
      )}
      {bar.tag !== undefined && (
        <span className={cn("pointer-events-none absolute -top-1.5 left-0.5 max-w-full truncate rounded bg-card px-1 text-[10px] leading-tight tabular-nums shadow-sm", tone)}>{bar.tag}</span>
      )}
    </>
  );
  const shared = cn("group relative flex w-full rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", bar.muted && "opacity-50");
  return (
    <div className="relative z-[1] my-1.5" style={{ gridColumn: `${from + 1} / ${to + 2}`, gridRow: lane + 1 }} data-timeline-bar={bar.id}>
      {bar.href ? (
        <a href={bar.href} title={bar.title} className={shared} onClick={bar.onClick && ((e) => (e.preventDefault(), bar.onClick!()))}>
          {body}
        </a>
      ) : bar.onClick ? (
        <button type="button" title={bar.title} className={cn(shared, "bg-transparent p-0")} onClick={bar.onClick}>
          {body}
        </button>
      ) : (
        <div title={bar.title} className={shared}>
          {body}
        </div>
      )}
    </div>
  );
}
