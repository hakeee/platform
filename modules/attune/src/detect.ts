/**
 * What attune learns, and the habits it notices in it. Pure functions over plain data, so they're tested
 * without a database; the server keeps the data encrypted and decides which suggestion, if any, to make.
 *
 * The data is counts, not a clickstream: per page (by href), command and choice, per day and part of the
 * day. It's kept for `KEEP_DAYS` days.
 */
import type { Place, Reason, Target } from "./contract.js";

export const KEEP_DAYS = 90;
/** At most this many pages, commands and choices are kept; the least used go first. */
export const MAX_KEYS = 600;

export interface Signals {
  v: 1;
  /** `p:<href>`, `c:<contractId>.<op>`, `k:<contractId>.<key>=<value>` → day → counts per part of the day. */
  counts: Record<string, Record<string, number[]>>;
  /** The page each `p:` key is. */
  places: Record<string, Place>;
  /** Pages visited lately, newest first. */
  recent: (Place & { at: string })[];
}

export const emptySignals = (): Signals => ({ v: 1, counts: {}, places: {}, recent: [] });

const DAY = 86_400_000;
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => dayOf(ms(day) + n * DAY);
export const weekdayOf = (day: string) => new Date(ms(day)).getUTCDay();

export const pageKey = (href: string) => `p:${href}`;
export const commandKey = (contractId: string, op: string) => `c:${contractId}.${op}`;
export const choiceKey = (contractId: string, key: string, value: string) => `k:${contractId}.${key}=${value}`;

export interface CountIn {
  day: string;
  part: number;
  key: string;
  count: number;
  place?: Place;
}

/** Adds a browser's counts and visits, drops what's older than `KEEP_DAYS` before `today`, and caps the keys. */
export function merge(s: Signals, counts: readonly CountIn[], visits: readonly (Place & { at: string })[], today: string): Signals {
  const oldest = addDays(today, -KEEP_DAYS);
  for (const c of counts) {
    if (c.day < oldest || c.day > addDays(today, 1)) continue; // a device clock far off
    const byDay = (s.counts[c.key] ??= {});
    const parts = (byDay[c.day] ??= [0, 0, 0, 0]);
    parts[c.part] = (parts[c.part] ?? 0) + c.count;
    if (c.place && c.key.startsWith("p:")) s.places[c.key] = { href: c.place.href, contractId: c.place.contractId, page: c.place.page };
  }
  for (const [key, byDay] of Object.entries(s.counts)) {
    for (const day of Object.keys(byDay)) if (day < oldest) delete byDay[day];
    if (!Object.keys(byDay).length) {
      delete s.counts[key];
      delete s.places[key];
    }
  }
  const keys = Object.keys(s.counts);
  if (keys.length > MAX_KEYS) {
    const total = (k: string) => Object.values(s.counts[k]!).reduce((n, p) => n + p.reduce((a, b) => a + b, 0), 0);
    for (const k of keys.sort((a, b) => total(a) - total(b)).slice(0, keys.length - MAX_KEYS)) {
      delete s.counts[k];
      delete s.places[k];
    }
  }
  const seen = new Set<string>();
  s.recent = [...visits]
    .reverse()
    .concat(s.recent)
    .filter((p) => !seen.has(p.href) && seen.add(p.href))
    .slice(0, 12);
  return s;
}

/** Days with anything recorded. */
export function activeDays(s: Signals): Set<string> {
  const days = new Set<string>();
  for (const byDay of Object.values(s.counts)) for (const [day, parts] of Object.entries(byDay)) if (parts.some((n) => n > 0)) days.add(day);
  return days;
}

/** On how many of `days` the key was counted (in `part`, if given). */
const hitsOn = (s: Signals, key: string, days: readonly string[], part?: number) =>
  days.filter((d) => {
    const parts = s.counts[key]?.[d];
    return !!parts && (part === undefined ? parts.some((n) => n > 0) : (parts[part] ?? 0) > 0);
  }).length;

export interface Candidate {
  /** What it's about, the same however often it's noticed: `pin:/clients/4`, `hide:/reports`, `knob:tasks.view=list`. */
  subject: string;
  target: Target;
  when: { weekday: number; part: number } | null;
  reason: Reason;
  score: number;
}

export interface KnobNow {
  contractId: string;
  key: string;
  values: readonly string[];
  /** The person's value now (set, or the module's default). */
  current: string;
}

export interface DetectContext {
  today: string;
  /** Nav hrefs the person sees: never suggested as pins (they're a click away), candidates for hiding. */
  nav: readonly string[];
  knobs?: readonly KnobNow[];
}

/** Thresholds: a habit needs this much evidence before it's suggested. */
export const ROUTINE = { weeks: 6, minActive: 4, minHits: 4, ratio: 0.75 };
export const FREQUENT = { days: 14, minActive: 8, minHits: 6, ratio: 0.8 };
export const UNUSED = { days: 45, minActive: 15 };
export const SETTLED = { days: 30, minDays: 3, share: 0.8 };

/** Every habit there's enough evidence for, best first. Whether to suggest one is the server's call. */
export function detect(s: Signals, ctx: DetectContext): Candidate[] {
  const active = activeDays(s);
  const nav = new Set(ctx.nav);
  const out: Candidate[] = [];

  const pages = Object.keys(s.counts).filter((k) => k.startsWith("p:") && s.places[k] && !nav.has(s.places[k]!.href));
  // Routine: the same page, the same weekday, the same part of the day.
  for (let weekday = 0; weekday < 7; weekday++) {
    const back = (weekdayOf(ctx.today) - weekday + 7) % 7;
    const dates = Array.from({ length: ROUTINE.weeks }, (_, i) => addDays(ctx.today, -back - 7 * i)).filter((d) => active.has(d));
    if (dates.length < ROUTINE.minActive) continue;
    for (const key of pages) {
      for (let part = 0; part < 4; part++) {
        const hits = hitsOn(s, key, dates, part);
        if (hits >= ROUTINE.minHits && hits / dates.length >= ROUTINE.ratio) {
          const place = s.places[key]!;
          out.push({
            subject: `pin:${place.href}`,
            target: { kind: "pin", place },
            when: { weekday, part },
            reason: { code: "routine", hits, of: dates.length, weekday, part },
            score: 3 + hits / dates.length,
          });
        }
      }
    }
  }
  // Frequent: most days the app is open.
  const recentActive = Array.from({ length: FREQUENT.days }, (_, i) => addDays(ctx.today, -i)).filter((d) => active.has(d));
  if (recentActive.length >= FREQUENT.minActive) {
    for (const key of pages) {
      const hits = hitsOn(s, key, recentActive);
      if (hits >= FREQUENT.minHits && hits / recentActive.length >= FREQUENT.ratio) {
        const place = s.places[key]!;
        out.push({
          subject: `pin:${place.href}`,
          target: { kind: "pin", place },
          when: null,
          reason: { code: "frequent", hits, of: recentActive.length },
          score: 2 + hits / recentActive.length,
        });
      }
    }
  }
  // Unused: a nav entry not opened for weeks while the app was used a lot. Only with that much history.
  const first = [...active].sort()[0];
  if (first && first <= addDays(ctx.today, -UNUSED.days)) {
    const window = Array.from({ length: UNUSED.days }, (_, i) => addDays(ctx.today, -i));
    const used = window.filter((d) => active.has(d));
    if (used.length >= UNUSED.minActive) {
      for (const h of ctx.nav) {
        if (hitsOn(s, pageKey(h), window) === 0) {
          out.push({
            subject: `hide:${h}`,
            target: { kind: "hide", href: h },
            when: null,
            reason: { code: "unused", hits: 0, of: used.length, days: UNUSED.days },
            score: 1,
          });
        }
      }
    }
  }
  // Settled: the same choice, made again and again.
  const choiceWindow = Array.from({ length: SETTLED.days }, (_, i) => addDays(ctx.today, -i));
  for (const knob of ctx.knobs ?? []) {
    const perValue = knob.values.map((value) => {
      const key = choiceKey(knob.contractId, knob.key, value);
      const days = hitsOn(s, key, choiceWindow);
      const count = choiceWindow.reduce((n, d) => n + (s.counts[key]?.[d]?.reduce((a, b) => a + b, 0) ?? 0), 0);
      return { value, days, count };
    });
    const anyDays = choiceWindow.filter((d) =>
      knob.values.some((v) => (s.counts[choiceKey(knob.contractId, knob.key, v)]?.[d] ?? []).some((n) => n > 0)),
    ).length;
    const total = perValue.reduce((n, v) => n + v.count, 0);
    const top = [...perValue].sort((a, b) => b.count - a.count)[0];
    if (!top || top.value === knob.current || anyDays < SETTLED.minDays || top.days < SETTLED.minDays || top.count / total < SETTLED.share) continue;
    out.push({
      subject: `knob:${knob.contractId}.${knob.key}=${top.value}`,
      target: { kind: "knob", contractId: knob.contractId, key: knob.key, value: top.value },
      when: null,
      reason: { code: "settled", hits: top.days, of: anyDays },
      score: 4 + top.count / total,
    });
  }
  // One candidate per subject: the best evidence for it.
  const best = new Map<string, Candidate>();
  for (const c of out) if (!best.has(c.subject) || best.get(c.subject)!.score < c.score) best.set(c.subject, c);
  return [...best.values()].sort((a, b) => b.score - a.score);
}

/** The pages opened on the most days in the last `days` days. */
export function topPlaces(s: Signals, today: string, days = 30, limit = 10): (Place & { days: number })[] {
  const window = Array.from({ length: days }, (_, i) => addDays(today, -i));
  return Object.keys(s.counts)
    .filter((k) => k.startsWith("p:") && s.places[k])
    .map((k) => ({ ...s.places[k]!, days: hitsOn(s, k, window) }))
    .filter((p) => p.days > 0)
    .sort((a, b) => b.days - a.days || a.href.localeCompare(b.href))
    .slice(0, limit);
}
