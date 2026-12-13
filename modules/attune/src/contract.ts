import { component, defineContract } from "@hakeee/module-host";
import { knobInfo } from "@hakeee/module-kit/knobs";
import { measureQuery, metricsQuery } from "@hakeee/module-kit/metrics";
import { suggestionDto, suggestionKey } from "@hakeee/module-kit/suggestions";
import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A surface the app declares (`createAttuneServer({ surfaces })`): a place pins and suggestions show, like `home`. */
export const surfaceName = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/)
  .max(40);
const name = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_.-]*$/)
  .max(60);
const href = z
  .string()
  .startsWith("/")
  .max(300)
  .refine((h) => !h.startsWith("//"), "a path in the app");

/**
 * Parts of the day, by the person's local hour: night (22–5), morning (5–11), afternoon (11–17), evening (17–22).
 * Habits are noticed per weekday and part ("Monday mornings").
 */
export const PARTS = ["night", "morning", "afternoon", "evening"] as const;
export const part = z.number().int().min(0).max(3);
export const partOf = (hour: number): number => (hour >= 22 || hour < 5 ? 0 : hour < 11 ? 1 : hour < 17 ? 2 : 3);

/** A page of the app, as the browser saw it. */
export const placeDto = z.object({ href, contractId: name, page: name });
export type Place = z.infer<typeof placeDto>;

/** When a pin matters most (a weekday and part of the day): it comes first then. */
export const whenDto = z.object({ weekday: z.number().int().min(0).max(6), part });

/**
 * What a change is about: a page to pin, a nav entry to hide, a module's knob to set, or a suggestion source's
 * change (`source`: a module's own proposal, worded by it; accepting and undoing call it back).
 */
export const targetDto = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pin"), place: placeDto }),
  z.object({ kind: z.literal("hide"), href }),
  z.object({ kind: z.literal("knob"), contractId: name, key: name, value: z.string().max(60) }),
  suggestionDto.extend({ kind: z.literal("source"), contractId: name }),
]);
export type Target = z.infer<typeof targetDto>;

/**
 * Why it was suggested, as numbers the web part words in the person's language:
 * - `routine`: on `hits` of the last `of` <weekday>s with the app open, during that part of the day;
 * - `frequent`: on `hits` of the last `of` days with the app open;
 * - `unused`: not opened in `days` days, while the app was used on `of` of them;
 * - `settled`: chosen on `hits` of the `of` days a choice was made.
 */
export const reasonDto = z.object({
  code: z.enum(["routine", "frequent", "unused", "settled"]),
  hits: z.number(),
  of: z.number(),
  days: z.number().optional(),
  /** 0 = Sunday. */
  weekday: z.number().int().min(0).max(6).optional(),
  part: part.optional(),
});
export type Reason = z.infer<typeof reasonDto>;

export const STATUSES = ["proposed", "accepted", "later", "never", "undone"] as const;

/** A change: suggested (and waiting, put off, declined) or in place (accepted or made by hand), or undone. */
export const itemDto = z.object({
  id: z.number(),
  surface: z.string(),
  status: z.enum(STATUSES),
  /** `suggested` by attune, or `manual`: the person did it themselves (a pin). */
  origin: z.enum(["suggested", "manual"]),
  target: targetDto,
  /** Routine pins: when they matter most, so they come first then. */
  when: whenDto.nullable(),
  reason: reasonDto.nullable(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
});
export type Item = z.infer<typeof itemDto>;

export const knobValueDto = z.object({ contractId: z.string(), key: z.string(), value: z.string() });
export type KnobValue = z.infer<typeof knobValueDto>;

export const stateDto = z.object({
  /** The person paused learning: nothing is recorded or suggested. */
  paused: z.boolean(),
  /** The open suggestion per surface (at most one each). */
  open: z.array(itemDto),
  /** Pins in place, per surface. */
  pins: z.array(itemDto),
  /** Nav entries the person hid. */
  hidden: z.array(z.string()),
  knobs: z.array(knobValueDto),
  /** Pages the person was on lately, newest first, with when (for "pick up where you left off"). */
  recent: z.array(placeDto.extend({ at: z.string() })),
});
export type AttuneState = z.infer<typeof stateDto>;

export const learnedDto = z.object({
  paused: z.boolean(),
  /** The first day anything was recorded, or null. */
  since: isoDate.nullable(),
  /** Days the app was used since then (that it knows of). */
  activeDays: z.number(),
  /** The pages opened most in the last 30 days. */
  places: z.array(placeDto.extend({ days: z.number() })),
  /** Every change suggested or made, newest first. */
  items: z.array(itemDto),
});
export type Learned = z.infer<typeof learnedDto>;

/** Counts from one browser since its last report: page opens and commands per day and part of the day, and choices. */
export const recordInput = z.object({
  counts: z
    .array(
      z.object({
        day: isoDate,
        part,
        /** `page` (`ref` is the place), `command` (`contractId.op`) or `choice` (`contractId.key=value`). */
        kind: z.enum(["page", "command", "choice"]),
        place: placeDto.optional(),
        ref: z.string().max(200).optional(),
        count: z.number().int().min(1).max(10_000),
      }),
    )
    .max(500),
  /** Pages visited, newest last. */
  places: z.array(placeDto.extend({ at: z.string() })).max(20),
  /** The nav entries this person sees now (hrefs), for noticing ones they never use. */
  nav: z.array(href).max(100),
  /** The person's local date now, for the detectors' "today". */
  today: isoDate,
  /** The person's language, for suggestion sources to word theirs in. */
  language: z.string().max(10).optional(),
});

/** Props of `Suggestion`: the open suggestion for one surface, with its reason and accept / not now / never. */
export interface SuggestionProps {
  surface?: string;
}
/** Props of `Pinned`: the person's pins on one surface, the ones that fit this time of day first. */
export interface PinnedProps {
  surface?: string;
  title?: string;
}
/** Props of `ResumeCard`: where the person was last time, to pick up from. */
export interface ResumeCardProps {
  /** Hrefs not to offer (the page it's on is never offered). */
  except?: readonly string[];
}

/**
 * Attune: the app learns how each person uses it, and proposes small changes they accept or decline —
 * pin what they open at the same time every week, set a module's default (a knob) they keep choosing, hide what
 * they never open — and remembers where they were. It never changes anything by itself, says why it suggests
 * something, shows everything it learned (`learned`), and forgets on request. Learned data is encrypted in the
 * person's vault. Limits are built in: one open suggestion per surface, a few a week, "not now" waits longer each
 * time, "never" is final, and nothing while learning is paused.
 */
export const attuneContract = defineContract({
  id: "attune",
  version: 1,
  queries: {
    /** What the person's app looks like now: pins, hidden nav, knobs, the open suggestion, recent places. */
    state: { input: z.object({}), output: stateDto },
    /** Everything learned and every change, for the "what the app learned" page. */
    learned: { input: z.object({}), output: learnedDto },
    /** The knobs of the app's knob sources (`createAttuneServer({ knobs })`), to word knob suggestions. */
    knobCatalog: {
      input: z.object({ language: z.string().optional() }),
      output: z.array(knobInfo.extend({ contractId: z.string() })),
      vault: false,
    },
    /** For dashboards (`reports`), as the caller: suggestions accepted, undone, declined; changes in place. */
    metrics: metricsQuery,
    measure: measureQuery,
  },
  commands: {
    /** A browser's usage counts since its last report; may open a suggestion. */
    record: { input: recordInput, output: z.object({ suggested: z.boolean() }) },
    /** Accept, put off ("not now": it may come back, later each time) or decline ("never") a suggestion. */
    decide: { input: z.object({ id: z.number(), decision: z.enum(["accept", "later", "never"]) }), output: itemDto },
    /** Undo a change in place: the pin goes, the nav entry comes back, the knob is the module's default again. */
    undo: { input: z.object({ id: z.number() }), output: itemDto },
    /** A declined suggestion may be suggested again. */
    reconsider: { input: z.object({ id: z.number() }), output: itemDto },
    /** Pin a page by hand; with `when`, it comes first on that weekday and part of the day. */
    pin: { input: z.object({ surface: surfaceName.optional(), place: placeDto, when: whenDto.nullable().optional() }), output: itemDto },
    /**
     * A change the person made in another module (a suggestion source), so it's listed with the rest and undone
     * here too (through the source's `revertSuggestion`). The same key again updates it.
     */
    note: {
      input: suggestionDto.pick({ key: true, title: true, why: true, href: true }).extend({ contractId: name }),
      output: itemDto,
      serverOnly: true,
    },
    /** A source's change is gone (undone there, or no longer offered): it stops being in place or waiting. */
    drop: { input: z.object({ contractId: name, key: suggestionKey }), output: z.object({ dropped: z.number() }), serverOnly: true },
    /** Pause or resume learning. While paused nothing is recorded or suggested; changes in place stay. */
    setPaused: { input: z.object({ paused: z.boolean() }), output: z.object({ paused: z.boolean() }), vault: false },
    /** Forget what was learned: usage counts and suggestions go; changes in place stay unless `everything`. */
    forget: { input: z.object({ everything: z.boolean().optional() }), output: z.object({ removed: z.number() }), vault: false },
  },
  pages: {
    /** What the app learned about the person, every change, pause and forget. */
    learned: { path: "/attune", params: z.object({}) },
  },
  components: {
    Suggestion: component<SuggestionProps>(),
    Pinned: component<PinnedProps>(),
    ResumeCard: component<ResumeCardProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["state", "learned"] },
  },
});
