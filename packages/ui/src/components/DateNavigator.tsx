import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "../lib/cn.js";
import { addDays, addMonths, endOfMonth, formatDate, startOfMonth, startOfWeek, todayIso } from "../lib/format.js";
import { Button } from "./Button.js";

export type DateUnit = "day" | "week" | "month";

/** The first day of the period `iso` is in. */
export const startOfPeriod = (iso: string, unit: DateUnit) => (unit === "week" ? startOfWeek(iso) : unit === "month" ? startOfMonth(iso) : iso);
/** The last day of the period starting at `start`. */
export const endOfPeriod = (start: string, unit: DateUnit) => (unit === "week" ? addDays(start, 6) : unit === "month" ? endOfMonth(start) : start);

/**
 * Previous / this / next for a day, week or month, with the period written
 * out ("1 – 7 Dec 2026"). `value` is the period's first day.
 */
export function DateNavigator({
  value,
  onChange,
  unit = "week",
  locale,
  labels = { previous: "Previous", next: "Next", current: unit === "day" ? "Today" : unit === "week" ? "This week" : "This month" },
  className,
}: {
  value: string;
  onChange(start: string): void;
  unit?: DateUnit;
  locale?: string;
  labels?: { previous: string; next: string; current: string };
  className?: string;
}) {
  const start = startOfPeriod(value, unit);
  const current = startOfPeriod(todayIso(), unit);
  const shift = (n: number) => (unit === "day" ? addDays(start, n) : unit === "week" ? addDays(start, 7 * n) : addMonths(start, n));
  const end = endOfPeriod(start, unit);
  const text =
    unit === "day"
      ? formatDate(start, { weekday: "long", day: "numeric", month: "long", year: "numeric" }, locale)
      : unit === "month"
        ? formatDate(start, { month: "long", year: "numeric" }, locale)
        : `${formatDate(start, { day: "numeric", month: "short" }, locale)} – ${formatDate(end, { day: "numeric", month: "short", year: "numeric" }, locale)}`;
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <Button variant="secondary" size="icon" aria-label={labels.previous} onClick={() => onChange(shift(-1))}>
        <ChevronLeft className="h-4 w-4" />
      </Button>
      <Button variant="secondary" size="sm" disabled={start === current} onClick={() => onChange(current)}>
        {labels.current}
      </Button>
      <Button variant="secondary" size="icon" aria-label={labels.next} onClick={() => onChange(shift(1))}>
        <ChevronRight className="h-4 w-4" />
      </Button>
      <span className="text-sm text-muted-foreground" aria-live="polite">
        {text}
      </span>
    </div>
  );
}
