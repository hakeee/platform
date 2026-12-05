import type { ReactNode } from "react";
import { cn } from "../lib/cn.js";

export interface AvailabilityBlock {
  id: string | number;
  /** "HH:MM" */
  time: string;
  durationMinutes: number;
  /** Tooltip: what it is. */
  title?: string;
  /** A CSS colour; default the row's colour, else muted. */
  color?: string | null;
}

export interface AvailabilityRow {
  id: string | number;
  label: ReactNode;
  /** Before the label, e.g. a map pin for rooms; without it a dot in `color`. */
  icon?: ReactNode;
  color?: string | null;
  busy: readonly AvailabilityBlock[];
  /** Part of what's being planned (the chosen person or room): listed first and marked. */
  highlighted?: boolean;
}

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const timeOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const overlaps = (a: { time: string; durationMinutes: number }, b: { time: string; durationMinutes: number }) =>
  minutesOf(a.time) < minutesOf(b.time) + b.durationMinutes && minutesOf(b.time) < minutesOf(a.time) + a.durationMinutes;

/** The time a click at `fraction` (0–1) of a row's width means, rounded to `step` minutes and kept inside the day. */
export function pickedTime(fraction: number, firstMinute: number, lastMinute: number, step = 15): string {
  const at = firstMinute + Math.round((fraction * (lastMinute - firstMinute)) / step) * step;
  return timeOf(Math.max(firstMinute, Math.min(at, lastMinute - step)));
}

/**
 * Who's free, like a meeting planner: a row per person or room, the day's
 * hours across, busy times as blocks. `slot` outlines the time being planned
 * and a highlighted row busy then says so; tapping a row picks the time there.
 * Over several dates (a weekly series), pass every date's blocks and `layers`:
 * each is fainter, so a time busy on all of them is solid.
 */
export function AvailabilityGrid({
  rows,
  slot,
  onPick,
  startHour = 7,
  endHour = 21,
  stepMinutes = 15,
  layers = 1,
  compact = false,
  busyLabel = "busy",
  className,
}: {
  rows: readonly AvailabilityRow[];
  slot?: { time: string; durationMinutes: number };
  onPick?(time: string): void;
  /** The day shown, stretched for blocks (or the slot) outside it. */
  startHour?: number;
  endHour?: number;
  stepMinutes?: number;
  /** How many dates the blocks come from (fades each block accordingly). */
  layers?: number;
  /** Fits a narrow sheet: no sideways scrolling, an hour label every other hour. */
  compact?: boolean;
  busyLabel?: string;
  className?: string;
}) {
  const blocks = rows.flatMap((r) => r.busy);
  const starts = [...blocks.map((b) => minutesOf(b.time)), ...(slot ? [minutesOf(slot.time)] : [])];
  const ends = [...blocks.map((b) => minutesOf(b.time) + b.durationMinutes), ...(slot ? [minutesOf(slot.time) + slot.durationMinutes] : [])];
  const first = Math.floor(Math.min(startHour * 60, ...starts) / 60) * 60;
  const last = Math.min(24 * 60, Math.ceil(Math.max(endHour * 60, ...ends) / 60) * 60);
  const span = last - first;
  const pct = (m: number) => `${((m - first) / span) * 100}%`;
  const hours = Array.from({ length: span / 60 + 1 }, (_, i) => first + i * 60);
  const labelled = compact ? hours.filter((h) => (h / 60) % 2 === 0) : hours;
  const grid = compact ? "grid-cols-[6rem_1fr]" : "grid-cols-[10rem_1fr]";
  const sorted = [...rows].sort((a, b) => Number(!!b.highlighted) - Number(!!a.highlighted));
  const clash = (row: AvailabilityRow) => !!slot && row.busy.some((b) => overlaps(b, slot));

  return (
    <div className={cn("overflow-x-auto rounded-xl border border-border bg-card", className)}>
      <div className={compact ? undefined : "min-w-[36rem]"}>
        <div className={cn("grid border-b border-border text-muted-foreground", compact ? "text-[10px]" : "text-xs", grid)}>
          <span />
          <div className="relative h-5">
            {labelled.map((h) => (
              <span key={h} className="absolute -translate-x-1/2 tabular-nums" style={{ left: pct(h) }}>
                {h / 60}
              </span>
            ))}
          </div>
        </div>
        {sorted.map((row) => (
          <div
            key={row.id}
            className={cn("grid border-b border-border last:border-b-0", grid, row.highlighted && "bg-primary/5")}
            data-availability-row={row.id}
          >
            <span className={cn("flex min-w-0 items-center gap-1.5 px-2 py-1.5", compact ? "text-xs" : "text-sm", row.highlighted && "font-medium")}>
              {row.icon ?? <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: row.color ?? "var(--muted-foreground)" }} />}
              <span className="truncate">{row.label}</span>
              {row.highlighted && clash(row) && <span className="shrink-0 text-warning">{busyLabel}</span>}
            </span>
            <div
              className={cn("relative", compact ? "h-8" : "h-11", onPick && "cursor-pointer")}
              onClick={(e) => {
                if (!onPick) return;
                const box = e.currentTarget.getBoundingClientRect();
                onPick(pickedTime(box.width ? (e.clientX - box.left) / box.width : 0, first, last, stepMinutes));
              }}
            >
              {hours.slice(1, -1).map((h) => (
                <span key={h} className="absolute inset-y-0 border-l border-border/60" style={{ left: pct(h) }} />
              ))}
              {row.busy.map((b) => (
                <span
                  key={b.id}
                  title={b.title ? `${b.time}–${timeOf(minutesOf(b.time) + b.durationMinutes)} · ${b.title}` : undefined}
                  className="absolute inset-y-1 rounded-sm"
                  style={{
                    left: pct(minutesOf(b.time)),
                    width: `${(b.durationMinutes / span) * 100}%`,
                    background: b.color ?? row.color ?? "var(--muted-foreground)",
                    opacity: layers > 1 ? Math.max(0.25, 1 / Math.sqrt(layers)) : 0.85,
                  }}
                />
              ))}
              {slot && (
                <span
                  className={cn(
                    "pointer-events-none absolute inset-y-0 rounded-sm border-2",
                    row.highlighted && clash(row) ? "border-warning" : "border-primary",
                  )}
                  style={{ left: pct(minutesOf(slot.time)), width: `${(slot.durationMinutes / span) * 100}%` }}
                />
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
