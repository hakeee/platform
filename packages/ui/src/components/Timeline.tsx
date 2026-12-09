import { ChevronLeft, ChevronRight } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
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
  /**
   * With the timeline's `onBarChange`: dragged to other dates (and rows, with
   * `rowChange`), its ends dragged to resize, or Alt+arrows from the keyboard.
   */
  editable?: boolean;
}

export interface TimelineRow {
  id: string | number;
  label: ReactNode;
  /** Under the label: a count, a link to plan the next one. */
  detail?: ReactNode;
  bars: readonly TimelineBar[];
  /** Takes no bars dragged from other rows and no new ones (a summary row). */
  locked?: boolean;
}

/** Where an edited bar ends up: its dates and row. */
export interface TimelineChange {
  start: string;
  end: string;
  rowId: TimelineRow["id"];
}

/** An arrow from one bar to another: `to` waits for `from` (a task blocked by another). */
export interface TimelineLink {
  from: TimelineBar["id"];
  to: TimelineBar["id"];
}

/** What a drag changes: the whole bar, or one of its ends. */
export type TimelineEdit = "move" | "start" | "end";

/** A bar's dates after moving it (or one end) by `periods` of `periodDays`; an end never passes the other. */
export function editedRange(range: { start: string; end: string }, edit: TimelineEdit, periods: number, periodDays = 1): { start: string; end: string } {
  const by = periods * periodDays;
  if (edit === "move") return { start: addDays(range.start, by), end: addDays(range.end, by) };
  if (edit === "start") {
    const start = addDays(range.start, by);
    return { start: start > range.end ? range.end : start, end: range.end };
  }
  const end = addDays(range.end, by);
  return { start: range.start, end: end < range.start ? range.start : end };
}

type Draft =
  | { kind: "bar"; rowId: TimelineRow["id"]; bar: TimelineBar; toRow: TimelineRow["id"]; start: string; end: string }
  | { kind: "new"; rowId: TimelineRow["id"]; start: string; end: string };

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
 *
 * Editing, like a calendar, is opt-in: with `onBarChange`, `editable` bars
 * are dragged to other dates, resized by their ends and (with `rowChange`)
 * dropped on other rows; Alt+←/→ moves a focused bar, Alt+Shift+←/→ its end,
 * Alt+↑/↓ its row; Escape cancels a drag. With `onCreate`, dragging across
 * a row's empty space (or clicking it) asks for a new bar there. The
 * timeline only reports; the app saves and passes the new rows back. While a
 * returned promise runs, the bar stays where it was dropped.
 *
 * `links` draw arrows from the end of one bar to the start of another, red
 * when the second starts before the first ends; both bars must be showing.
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
  onBarChange,
  onCreate,
  rowChange = false,
  links,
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
  /** An editable bar was dragged or moved by keyboard; `from` is the row it was in. */
  onBarChange?(bar: TimelineBar, change: TimelineChange, from: TimelineRow["id"]): void | Promise<unknown>;
  /** Dragged (or clicked) across a row's empty space: the dates it covers. */
  onCreate?(rowId: TimelineRow["id"], range: { start: string; end: string }): void;
  /** Bars may be dragged to other (unlocked) rows. */
  rowChange?: boolean;
  /** Arrows between bars (by id): what waits for what. */
  links?: readonly TimelineLink[];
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
    if (startsMonth)
      months.push({ label: formatDate(p, { month: "short", ...(i === 0 || p.slice(5, 7) === "01" ? { year: "numeric" } : {}) }, locale), span: 1 });
    else months.at(-1)!.span++;
  }
  const cell = unit === "week" ? "minmax(1.75rem, 1fr)" : "minmax(1.5rem, 1fr)";

  // --- editing ---------------------------------------------------------------------
  const [draft, setDraft] = useState<Draft | null>(null);
  const suppressClick = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  const editing = !!onBarChange || !!onCreate;
  const rowOf = (id: string | undefined) => rows.find((r) => String(r.id) === id);
  const rowAt = (x: number, y: number) => rowOf(document.elementFromPoint?.(x, y)?.closest<HTMLElement>("[data-timeline-row]")?.dataset.timelineRow);

  /** Tells the app; keeps the bar where it was dropped while the app saves. */
  const commit = (row: TimelineRow, bar: TimelineBar, change: TimelineChange, refocus = false) => {
    if (change.start === bar.start && change.end === bar.end && change.rowId === row.id) return setDraft(null);
    const result = onBarChange?.(bar, change, row.id);
    const done = () => {
      setDraft(null);
      if (refocus)
        requestAnimationFrame(() =>
          container.current
            ?.querySelector<HTMLElement>(
              `[data-timeline-row="${CSS.escape(String(change.rowId))}"] [data-timeline-bar="${CSS.escape(String(bar.id))}"] [data-bar-body]`,
            )
            ?.focus(),
        );
    };
    if (result && typeof (result as Promise<unknown>).finally === "function") {
      setDraft({ kind: "bar", rowId: row.id, bar, toRow: change.rowId, start: change.start, end: change.end });
      void (result as Promise<unknown>).catch(() => undefined).finally(done);
    } else done();
  };

  /** Follows the pointer on the window until it's let go (or Escape). */
  const follow = (onMove: (event: PointerEvent) => void, onUp: (event: PointerEvent) => void) => {
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape);
    };
    const up = (event: PointerEvent) => (stop(), onUp(event));
    const cancel = () => (stop(), setDraft(null));
    const escape = (event: globalThis.KeyboardEvent) => event.key === "Escape" && cancel();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape);
  };

  const dragBar = (event: ReactPointerEvent, row: TimelineRow, bar: TimelineBar, edit: TimelineEdit) => {
    if (!onBarChange || !bar.editable || event.button !== 0) return;
    event.stopPropagation();
    const lane = (event.currentTarget as HTMLElement).closest("[data-timeline-lane]")!;
    const width = lane.getBoundingClientRect().width / columns || 1;
    const x0 = event.clientX;
    const y0 = event.clientY;
    let moved = false;
    const at = (e: PointerEvent): TimelineChange => {
      const target = rowChange && edit === "move" ? rowAt(e.clientX, e.clientY) : undefined;
      return { ...editedRange(bar, edit, Math.round((e.clientX - x0) / width), periodDays), rowId: target && !target.locked ? target.id : row.id };
    };
    follow(
      (e) => {
        if (!moved && Math.hypot(e.clientX - x0, e.clientY - y0) < 4) return;
        moved = true;
        const change = at(e);
        setDraft({ kind: "bar", rowId: row.id, bar, toRow: change.rowId, start: change.start, end: change.end });
      },
      (e) => {
        if (!moved) return;
        suppressClick.current = true;
        setTimeout(() => (suppressClick.current = false), 0);
        commit(row, bar, at(e));
      },
    );
  };

  const drawNew = (event: ReactPointerEvent<HTMLElement>, row: TimelineRow) => {
    if (!onCreate || row.locked || event.button !== 0 || event.pointerType === "touch") return;
    if ((event.target as Element).closest("[data-timeline-bar]")) return;
    const box = event.currentTarget.getBoundingClientRect();
    const colAt = (x: number) => Math.max(0, Math.min(columns - 1, Math.floor(((x - box.left) / (box.width || 1)) * columns)));
    const anchor = colAt(event.clientX);
    const range = (x: number) => {
      const c = colAt(x);
      return { start: periods[Math.min(anchor, c)]!, end: addDays(periods[Math.max(anchor, c)]!, periodDays - 1) };
    };
    event.preventDefault();
    setDraft({ kind: "new", rowId: row.id, ...range(event.clientX) });
    follow(
      (e) => setDraft({ kind: "new", rowId: row.id, ...range(e.clientX) }),
      (e) => {
        setDraft(null);
        onCreate(row.id, range(e.clientX));
      },
    );
  };

  const keyBar = (event: KeyboardEvent, row: TimelineRow, bar: TimelineBar) => {
    if (!onBarChange || !bar.editable || !event.altKey) return;
    const sideways = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    const updown = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (sideways) {
      event.preventDefault();
      commit(row, bar, { ...editedRange(bar, event.shiftKey ? "end" : "move", sideways, periodDays), rowId: row.id }, true);
    } else if (updown && rowChange) {
      event.preventDefault();
      const index = rows.indexOf(row);
      let next = index + updown;
      while (rows[next]?.locked) next += updown;
      const target = rows[next];
      if (target) commit(row, bar, { start: bar.start, end: bar.end, rowId: target.id }, true);
    }
  };

  // The bar being dragged (or saved) shows where it would go.
  const shown =
    draft?.kind === "bar"
      ? rows.map((r) => {
          const bars = r.bars.filter((b) => !(r.id === draft.rowId && b.id === draft.bar.id));
          return r.id === draft.toRow
            ? { ...r, bars: [...bars, { ...draft.bar, start: draft.start, end: draft.end }] }
            : bars.length === r.bars.length
              ? r
              : { ...r, bars };
        })
      : rows;
  const moving = draft?.kind === "bar" ? draft.bar.id : undefined;

  // Arrows are measured from the drawn bars, after layout and whenever the grid resizes.
  const grid = useRef<HTMLDivElement>(null);
  const markerId = useId();
  const [arrows, setArrows] = useState<{ key: string; d: string; late: boolean }[]>([]);
  const layoutKey = JSON.stringify([links ?? [], first, columns, shown.map((r) => r.bars.map((b) => [b.id, b.start, b.end]))]);
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el || !links?.length) return setArrows((a) => (a.length ? [] : a));
    const measure = () => {
      const box = el.getBoundingClientRect();
      const barOf = (id: TimelineBar["id"]) => shown.flatMap((r) => r.bars).find((b) => b.id === id);
      const rect = (id: TimelineBar["id"]) =>
        el.querySelector(`[data-timeline-bar="${CSS.escape(String(id))}"] [data-bar-body]`)?.getBoundingClientRect() ??
        el.querySelector(`[data-timeline-bar="${CSS.escape(String(id))}"]`)?.getBoundingClientRect();
      const next = links.flatMap((l) => {
        const [a, b, fromBar, toBar] = [rect(l.from), rect(l.to), barOf(l.from), barOf(l.to)];
        if (!a || !b || !fromBar || !toBar) return [];
        const x1 = a.right - box.left;
        const y1 = a.top + a.height / 2 - box.top;
        const x2 = b.left - box.left;
        const y2 = b.top + b.height / 2 - box.top;
        const bend = Math.max(x1 + 6, Math.min(x2 - 6, x1 + 12));
        return [{ key: `${l.from}>${l.to}`, d: `M${x1} ${y1} H${bend} V${y2} H${x2 - 2}`, late: toBar.start <= fromBar.end }];
      });
      setArrows((before) => (JSON.stringify(before) === JSON.stringify(next) ? before : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // layoutKey stands for the links, the rows' bars and the visible range.
  }, [layoutKey]);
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

      <div ref={container} className={cn("overflow-x-auto rounded-xl border border-border bg-card", editing && "select-none")}>
        <div ref={grid} className="relative grid w-max min-w-full text-xs" style={{ gridTemplateColumns: `minmax(8rem, 11rem) repeat(${columns}, ${cell})` }}>
          {arrows.length > 0 && (
            <svg className="pointer-events-none absolute inset-0 z-[3] h-full w-full overflow-visible" aria-hidden="true" data-timeline-links>
              <defs>
                {(["on", "late"] as const).map((k) => (
                  <marker key={k} id={`${markerId}-${k}`} viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0 0 L6 3 L0 6 z" className={k === "late" ? "fill-destructive" : "fill-muted-foreground"} />
                  </marker>
                ))}
              </defs>
              {arrows.map((a) => (
                <path
                  key={a.key}
                  d={a.d}
                  fill="none"
                  strokeWidth={1.5}
                  className={a.late ? "stroke-destructive" : "stroke-muted-foreground"}
                  markerEnd={`url(#${CSS.escape(`${markerId}-${a.late ? "late" : "on"}`)})`}
                  data-link={a.key}
                  data-late={a.late || undefined}
                />
              ))}
            </svg>
          )}
          <div className="sticky left-0 z-10 row-span-2 border-b border-border bg-card" />
          {months.map((m, i) => (
            <div key={i} className="truncate border-b border-l border-border px-1 pt-1.5 font-medium" style={{ gridColumn: `span ${m.span}` }}>
              {m.label}
            </div>
          ))}
          {periods.map((p, i) => (
            <div
              key={p}
              className={cn(
                "border-b border-border pb-1 text-center tabular-nums text-muted-foreground",
                weekend(p) && "bg-muted/50",
                i === todayColumn && "bg-primary/10 font-semibold text-primary",
              )}
            >
              {Number(p.slice(8, 10))}
            </div>
          ))}

          {rows.length === 0 && (
            <div className="px-3 py-6 text-center text-sm text-muted-foreground" style={{ gridColumn: `1 / span ${columns + 1}` }}>
              {emptyText}
            </div>
          )}
          {shown.map((row) => {
            const visible = row.bars.filter((b) => b.end >= first && b.start <= last);
            const lanes = lanesOf(visible, column);
            const laneCount = Math.max(1, ...[...lanes.values()].map((l) => l + 1));
            return (
              <div key={row.id} className="contents" data-timeline-row={row.id}>
                <div className="sticky left-0 z-10 flex flex-col justify-center gap-0.5 border-b border-border bg-card px-3 py-2">
                  <span className="truncate text-sm font-medium">{row.label}</span>
                  {row.detail && <span className="text-muted-foreground">{row.detail}</span>}
                </div>
                <div
                  className={cn(
                    "relative grid border-b border-border",
                    draft?.kind === "bar" && draft.toRow === row.id && draft.toRow !== draft.rowId && "bg-primary/5",
                    onCreate && !row.locked && "cursor-cell",
                  )}
                  style={{ gridColumn: `span ${columns}`, gridTemplateColumns: `repeat(${columns}, ${cell})` }}
                  data-timeline-lane
                  onPointerDown={onCreate ? (e) => drawNew(e, row) : undefined}
                >
                  {periods.map((p, i) =>
                    weekend(p) || i === todayColumn ? (
                      <div
                        key={p}
                        className={cn("pointer-events-none", i === todayColumn ? "bg-primary/10" : "bg-muted/50")}
                        style={{ gridColumn: i + 1, gridRow: `1 / span ${laneCount}` }}
                      />
                    ) : null,
                  )}
                  {visible.map((bar) => (
                    <Bar
                      key={bar.id}
                      bar={bar}
                      lane={lanes.get(bar.id) ?? 0}
                      column={column}
                      columns={columns}
                      locale={locale}
                      dragging={bar.id === moving && draft?.kind === "bar" && draft.toRow === row.id}
                      editable={!!onBarChange && !!bar.editable}
                      suppressClick={() => suppressClick.current}
                      onDrag={(e, edit) => dragBar(e, row, bar, edit)}
                      onKey={(e) => keyBar(e, row, bar)}
                    />
                  ))}
                  {draft?.kind === "new" && draft.rowId === row.id && (
                    <div
                      className="pointer-events-none relative z-[2] my-1.5 h-8 rounded-md border-2 border-dashed border-primary bg-primary/10"
                      style={{ gridColumn: `${column(draft.start) + 1} / ${column(draft.end) + 2}`, gridRow: 1 }}
                      data-timeline-draft
                    />
                  )}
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

const span = (start: string, end: string, locale?: string) =>
  start === end
    ? formatDate(start, { day: "numeric", month: "short" }, locale)
    : `${formatDate(start, { day: "numeric", month: "short" }, locale)} – ${formatDate(end, { day: "numeric", month: "short" }, locale)}`;

function Bar({
  bar,
  lane,
  column,
  columns,
  locale,
  dragging = false,
  editable = false,
  suppressClick = () => false,
  onDrag,
  onKey,
}: {
  bar: TimelineBar;
  lane: number;
  column(iso: string): number;
  columns: number;
  locale?: string;
  dragging?: boolean;
  editable?: boolean;
  suppressClick?(): boolean;
  onDrag?(event: ReactPointerEvent, edit: TimelineEdit): void;
  onKey?(event: KeyboardEvent): void;
}) {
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
          className={cn(
            "flex h-8 min-w-0 flex-1 items-center truncate px-2 text-[11px] font-medium group-hover:brightness-110",
            start >= 0 && "rounded-l-md",
            end <= columns - 1 && "rounded-r-md",
          )}
          style={{ background: fill, color: foreground }}
        >
          <span className="truncate">{bar.text}</span>
        </span>
      )}
      {dragging ? (
        <span className="pointer-events-none absolute -top-2 left-0.5 whitespace-nowrap rounded bg-foreground px-1 text-[10px] leading-tight tabular-nums text-background shadow-sm">
          {span(bar.start, bar.end, locale)}
        </span>
      ) : (
        bar.tag !== undefined && (
          <span
            className={cn(
              "pointer-events-none absolute -top-1.5 left-0.5 max-w-full truncate rounded bg-card px-1 text-[10px] leading-tight tabular-nums shadow-sm",
              tone,
            )}
          >
            {bar.tag}
          </span>
        )
      )}
    </>
  );
  const shared = cn(
    "group relative flex w-full rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    bar.muted && "opacity-50",
    editable && "cursor-grab touch-none",
    dragging && "cursor-grabbing shadow-lg ring-2 ring-ring",
  );
  const edit = editable
    ? {
        onPointerDown: (e: ReactPointerEvent) => onDrag?.(e, "move"),
        onKeyDown: (e: KeyboardEvent) => onKey?.(e),
        "aria-keyshortcuts": "Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Alt+ArrowUp Alt+ArrowDown",
        draggable: false,
      }
    : {};
  const handle = (side: "start" | "end") => (
    <span
      aria-hidden
      data-edge={side}
      className={cn("absolute inset-y-0 z-[2] w-2 cursor-ew-resize touch-none", side === "start" ? "left-0" : "right-0")}
      onPointerDown={(e) => onDrag?.(e, side)}
    />
  );
  return (
    <div
      className={cn("relative my-1.5", dragging ? "z-[3]" : "z-[1]")}
      style={{ gridColumn: `${from + 1} / ${to + 2}`, gridRow: lane + 1 }}
      data-timeline-bar={bar.id}
    >
      {bar.href ? (
        <a
          href={bar.href}
          title={bar.title}
          className={shared}
          data-bar-body
          {...edit}
          onClick={(e) => {
            if (suppressClick()) return e.preventDefault();
            if (bar.onClick) (e.preventDefault(), bar.onClick());
          }}
        >
          {body}
        </a>
      ) : bar.onClick ? (
        <button
          type="button"
          title={bar.title}
          className={cn(shared, "bg-transparent p-0")}
          data-bar-body
          {...edit}
          onClick={() => suppressClick() || bar.onClick!()}
        >
          {body}
        </button>
      ) : (
        <div title={bar.title} className={shared} data-bar-body tabIndex={editable ? 0 : undefined} {...edit}>
          {body}
        </div>
      )}
      {editable && !bar.marks && start >= 0 && handle("start")}
      {editable && !bar.marks && end <= columns - 1 && handle("end")}
    </div>
  );
}
