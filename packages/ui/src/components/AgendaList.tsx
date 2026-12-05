import type { ReactNode } from "react";
import { cn } from "../lib/cn.js";
import { formatDate, todayIso } from "../lib/format.js";
import type { WeekGridEvent } from "./WeekGrid.js";

const endTime = (time: string, minutes: number) => {
  const total = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + minutes;
  return `${String(Math.floor(total / 60) % 24).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

/**
 * WeekGrid's events as a list, day by day: what phones show instead of the
 * grid. Same events, same colours and tones; days without any say so.
 *
 * ```tsx
 * <AgendaList className="md:hidden" days={days} events={events} onSelect={open} />
 * <WeekGrid className="max-md:hidden" days={days} events={events} onSelect={open} />
 * ```
 */
export function AgendaList<E extends WeekGridEvent>({
  days,
  events,
  onSelect,
  locale,
  emptyText = "Nothing planned",
  todayLabel = "today",
  className,
}: {
  days: readonly string[];
  events: readonly E[];
  onSelect?(event: E): void;
  locale?: string;
  emptyText?: ReactNode;
  todayLabel?: string;
  className?: string;
}) {
  const today = todayIso();
  return (
    <div className={cn("flex flex-col gap-4", className)}>
      {days.map((day) => {
        const list = events.filter((e) => e.date === day).sort((a, b) => a.time.localeCompare(b.time));
        return (
          <section key={day} className="flex flex-col gap-1.5" aria-label={formatDate(day, { weekday: "long", day: "numeric", month: "long" }, locale)}>
            <h3 className={cn("text-sm font-semibold", day === today && "text-primary")}>
              {formatDate(day, { weekday: "long", day: "numeric", month: "short" }, locale)}
              {day === today && ` · ${todayLabel}`}
            </h3>
            {list.length ? (
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                {list.map((e) => {
                  const tone = e.tone ?? "primary";
                  const bar = tone === "cancelled" ? "var(--border)" : (e.color ?? (tone === "primary" ? "var(--primary)" : "var(--muted-foreground)"));
                  const row = (
                    <>
                      <span className={cn("w-1 self-stretch rounded-full", e.warning && "ring-2 ring-warning")} style={{ background: bar }} />
                      <span className="w-24 shrink-0 tabular-nums text-muted-foreground">
                        {e.time}–{endTime(e.time, e.durationMinutes)}
                      </span>
                      <span className={cn("min-w-0 flex-1", tone === "cancelled" && "text-muted-foreground line-through")}>
                        <span className="block truncate font-medium">{e.title}</span>
                        {e.subtitle && <span className="block truncate text-xs text-muted-foreground">{e.subtitle}</span>}
                      </span>
                    </>
                  );
                  const classes = "flex w-full items-center gap-3 bg-transparent px-3 py-2 text-left text-sm";
                  return onSelect ? (
                    <button key={e.id} type="button" className={cn(classes, "hover:bg-accent")} onClick={() => onSelect(e)}>
                      {row}
                    </button>
                  ) : (
                    <div key={e.id} className={classes}>
                      {row}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{emptyText}</p>
            )}
          </section>
        );
      })}
    </div>
  );
}
