/**
 * Date maths for schedules, shared by everything that repeats: lessons and
 * course terms, room bookings, availability windows, recurring tasks and
 * recurring costs. Pure functions over ISO dates (`YYYY-MM-DD`) and wall-clock
 * times (`HH:MM`), no database and no time zone shifts until `zonedToUtc`.
 */

// --- Dates as day numbers ------------------------------------------------------

/** Calendar dates as UTC day numbers: ISO dates have no time zone, and DST must not shift them. */
export const dayNumber = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!) / 86_400_000;
};
export const fromDayNumber = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
export const addDays = (iso: string, days: number) => fromDayNumber(dayNumber(iso) + days);
export const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);
/** 0 = Monday … 6 = Sunday. */
export const weekdayOf = (iso: string) => (new Date(dayNumber(iso) * 86_400_000).getUTCDay() + 6) % 7;
/** The Monday of `iso`'s week. */
export const weekStart = (iso: string) => addDays(iso, -weekdayOf(iso));
/** The date with weekday `weekday` (0 = Monday) in the week of `iso`. */
export const inWeek = (iso: string, weekday: number) => addDays(weekStart(iso), weekday);
/** `iso` moved by whole months, the day kept or cut to the month's last (31 January + 1 = 28 February). */
export const addMonths = (iso: string, months: number) => {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 10);
  return `${first.slice(0, 8)}${[monthEnd(first).slice(8), String(d).padStart(2, "0")].sort()[0]}`;
};
/** The last day of a month, from any day in it or `YYYY-MM`. */
export const monthEnd = (iso: string) => {
  const [y, m] = iso.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

export const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
export const timeOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** A date range, both ends inclusive. Long ranges are refused so one request can't compute years of sessions in memory. */
export interface DateRange {
  from: string;
  to: string;
}
export function rangeProblem(range: DateRange, maxDays = 731): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(range.from) || !/^\d{4}-\d{2}-\d{2}$/.test(range.to)) return "dates must be YYYY-MM-DD";
  const days = daysBetween(range.from, range.to);
  if (days < 0) return "the range ends before it starts";
  if (days > maxDays) return `at most ${maxDays} days`;
  return null;
}

// --- Recurrence ----------------------------------------------------------------

/**
 * A repeating rule: once on its start date (`everyDays` 0), or every N days
 * (7 = weekly, 14 = fortnightly, 1 = daily) until its end. Optionally a term:
 * exactly `count` dates, with regular breaks and holidays pushing later dates on.
 */
export interface Recurrence {
  startDate: string;
  endDate?: string | null;
  everyDays: number;
  /** A term: exactly this many dates; breaks don't count. */
  count?: number | null;
  /** Every Nth step from the start is a break (4 = three on, one off). */
  breakEvery?: number | null;
  /** Which step (1 = the first) has the first regular break; null = step `breakEvery`. */
  breakStart?: number | null;
  /** Extra break days (holidays): a date that falls on one moves the rest one step later. */
  breakDates?: readonly string[] | null;
}

function regularBreak(rule: Pick<Recurrence, "breakEvery" | "breakStart">, step: number) {
  if (!rule.breakEvery) return false;
  const first = rule.breakStart ?? rule.breakEvery;
  return step + 1 >= first && (step + 1 - first) % rule.breakEvery === 0;
}

/** A term's dates and the breaks before its last date. Steps count from the start, so regular breaks stay put when a holiday is added. */
export function termDates(rule: Recurrence): { dates: string[]; breaks: string[] } {
  const step = Math.max(1, rule.everyDays);
  const skip = new Set(rule.breakDates ?? []);
  const count = rule.count ?? 0;
  const dates: string[] = [];
  const breaks: string[] = [];
  const start = dayNumber(rule.startDate);
  // Bounded: a term can't need more than three times its dates in steps.
  for (let n = 0; dates.length < count && n < count * 3 + 60; n++) {
    const date = fromDayNumber(start + n * step);
    if (regularBreak(rule, n) || skip.has(date)) breaks.push(date);
    else dates.push(date);
  }
  return { dates, breaks };
}

/** The rule's dates within the range. */
export function datesIn(rule: Recurrence, range: DateRange): string[] {
  if (rule.count) return termDates(rule).dates.filter((d) => d >= range.from && d <= range.to);
  const last = rule.endDate && rule.endDate < range.to ? rule.endDate : range.to;
  if (rule.everyDays === 0) return rule.startDate >= range.from && rule.startDate <= last ? [rule.startDate] : [];
  const step = rule.everyDays;
  const start = dayNumber(rule.startDate);
  const out: string[] = [];
  for (let day = start + Math.max(0, Math.ceil((dayNumber(range.from) - start) / step)) * step, end = dayNumber(last); day <= end; day += step)
    out.push(fromDayNumber(day));
  return out;
}

export function isDateOf(rule: Recurrence, date: string): boolean {
  if (rule.count) return termDates(rule).dates.includes(date);
  if (date < rule.startDate || (rule.endDate && date > rule.endDate)) return false;
  if (rule.everyDays === 0) return date === rule.startDate;
  return daysBetween(rule.startDate, date) % rule.everyDays === 0;
}

/** Which date of the rule this is, from 0 (a term's breaks don't count), or null if it isn't one. */
export function indexOf(rule: Recurrence, date: string): number | null {
  if (!isDateOf(rule, date)) return null;
  if (rule.count) return termDates(rule).dates.indexOf(date);
  if (rule.everyDays === 0) return 0;
  return daysBetween(rule.startDate, date) / rule.everyDays;
}

/**
 * A stable key per occurrence: `<seriesId>:<original date>`. It survives the
 * occurrence being moved (an exception keyed by it carries the new date), so
 * logs and notes attached to a session stay attached.
 */
export const occurrenceKey = (seriesId: number | string, originalDate: string) => `${seriesId}:${originalDate}`;
export function parseOccurrenceKey(key: string): { seriesId: string; date: string } | null {
  const m = key.match(/^(.+):(\d{4}-\d{2}-\d{2})$/);
  return m ? { seriesId: m[1]!, date: m[2]! } : null;
}

export interface Exception {
  /** The occurrence's original date. */
  date: string;
  cancelled?: boolean;
  /** Moved to. */
  newDate?: string | null;
  newTime?: string | null;
}

export interface Occurrence {
  key: string;
  originalDate: string;
  date: string;
  time: string;
  durationMinutes: number;
  cancelled: boolean;
  /** Which occurrence of the series, from 0. */
  index: number;
}

/**
 * A series' occurrences in the range, exceptions applied. Moved occurrences
 * appear where they moved to (also when their original date is outside the
 * range), and vanish from where they were.
 */
export function occurrences(
  series: { id: number | string; rule: Recurrence; time: string; durationMinutes: number },
  range: DateRange,
  exceptions: readonly Exception[] = [],
): Occurrence[] {
  const byDate = new Map(exceptions.map((e) => [e.date, e]));
  const out: Occurrence[] = [];
  const add = (originalDate: string) => {
    const e = byDate.get(originalDate);
    const date = e?.newDate ?? originalDate;
    if (date < range.from || date > range.to) return;
    out.push({
      key: occurrenceKey(series.id, originalDate),
      originalDate,
      date,
      time: e?.newTime ?? series.time,
      durationMinutes: series.durationMinutes,
      cancelled: !!e?.cancelled,
      index: indexOf(series.rule, originalDate) ?? 0,
    });
  };
  const own = datesIn(series.rule, range);
  for (const d of own) add(d);
  for (const e of exceptions) if (e.newDate && !own.includes(e.date) && isDateOf(series.rule, e.date)) add(e.date);
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}

// --- Rotas ---------------------------------------------------------------------

/**
 * A rota is a list of turns, each the people on that occurrence; occurrence n
 * gets turn n mod the number of turns. `[[a]]` is one person every time,
 * `[[a], [b]]` every other time each, `[[a, b]]` both always.
 */
export type Rota<T = number> = readonly (readonly T[])[];

export const onTurn = <T>(rota: Rota<T>, index: number): T[] => (rota.length ? [...rota[index % rota.length]!] : []);

/** The same rota starting from turn `by` (a series split mid-way carries on where the old one was). */
export function rotateRota<T>(rota: readonly T[], by: number): T[] {
  if (!rota.length) return [];
  const n = by % rota.length;
  return [...rota.slice(n), ...rota.slice(0, n)];
}

export const normalizeRota = (rota: Rota): number[][] => rota.map((turn) => [...new Set(turn)].sort((a, b) => a - b));

/** An even share of an amount between `n` people, rounded to whole units. */
export const share = (full: number, n: number) => Math.round(full / Math.max(1, n));

// --- Clashes -------------------------------------------------------------------

export interface Booked {
  key: string;
  date: string;
  time: string;
  durationMinutes: number;
  /** People on it (trainers, staff). */
  people: readonly (number | string)[];
  /** Rooms or other resources it occupies. */
  resources: readonly (number | string)[];
  cancelled?: boolean;
}

/** Same day and the time spans overlap (touching end-to-start doesn't count). */
export const overlaps = (a: Pick<Booked, "date" | "time" | "durationMinutes">, b: Pick<Booked, "date" | "time" | "durationMinutes">) =>
  a.date === b.date && minutesOf(a.time) < minutesOf(b.time) + b.durationMinutes && minutesOf(b.time) < minutesOf(a.time) + a.durationMinutes;

export type Clash<S> = { reason: "person" | "resource"; with: S };

/** For each item, what it clashes with: a person on both, or a shared resource, at an overlapping time. */
export function findClashes<S extends Booked>(items: readonly S[]): Map<string, Clash<S>[]> {
  const result = new Map<string, Clash<S>[]>();
  const byDate = new Map<string, S[]>();
  for (const s of items) if (!s.cancelled) byDate.set(s.date, [...(byDate.get(s.date) ?? []), s]);
  const push = (key: string, c: Clash<S>) => result.set(key, [...(result.get(key) ?? []), c]);
  for (const day of byDate.values()) {
    for (let i = 0; i < day.length; i++) {
      for (let j = i + 1; j < day.length; j++) {
        const a = day[i]!;
        const b = day[j]!;
        if (!overlaps(a, b)) continue;
        if (a.people.some((p) => b.people.includes(p))) {
          push(a.key, { reason: "person", with: b });
          push(b.key, { reason: "person", with: a });
        }
        if (a.resources.some((r) => b.resources.includes(r))) {
          push(a.key, { reason: "resource", with: b });
          push(b.key, { reason: "resource", with: a });
        }
      }
    }
  }
  return result;
}

// --- Free slots ----------------------------------------------------------------

/**
 * Start times in a window (minutes since midnight, `[from, to)`) every `step`
 * minutes where something `duration` long fits and overlaps none of `busy`.
 * Starts align to the window's own start; `notBefore` drops the past.
 */
export function freeStarts(
  window: { from: number; to: number },
  busy: readonly (readonly [number, number])[],
  duration: number,
  step = 30,
  notBefore = -1,
): number[] {
  const out: number[] = [];
  for (let t = window.from; t + duration <= window.to; t += step) {
    if (t < notBefore) continue;
    if (busy.some(([s, e]) => t < e && s < t + duration)) continue;
    out.push(t);
  }
  return out;
}

/** Busy intervals of one day merged and sorted, for display ("busy 9:00–12:30"). */
export function mergeBusy(busy: readonly (readonly [number, number])[]): [number, number][] {
  const sorted = [...busy].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [s, e] of sorted) {
    const last = out.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

// --- Time zones ----------------------------------------------------------------

/** Offset of `timeZone` from UTC at instant `ms`, in ms. */
function offsetAt(ms: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Wall-clock `date` + `time` in `timeZone` as a UTC instant (ms). */
export function zonedToUtc(date: string, time: string, timeZone: string): number {
  const wall = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), +time.slice(0, 2), +time.slice(3, 5));
  // Two passes: the offset at the first guess can differ near a DST change.
  const first = wall - offsetAt(wall, timeZone);
  return wall - offsetAt(first, timeZone);
}

/** Today's date in `timeZone` (the server's clock may run in UTC). */
export function todayIn(timeZone: string, now = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}
