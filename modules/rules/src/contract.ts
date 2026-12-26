import { component, defineContract } from "@hakeee/module-host";
import { automationAction, automationTrigger } from "@hakeee/module-kit/automation";
import { lookupInput, lookupItem } from "@hakeee/module-kit/records";
import { z } from "zod";

export const condition = z.object({
  /** A dotted path into the event payload, e.g. `ref` or `task.labels`. */
  path: z
    .string()
    .regex(/^[A-Za-z_][\w.]*$/)
    .max(80),
  /** `gt` and `lt`: more or less than a number, or after or before a day (`YYYY-MM-DD`; a timestamp counts as its day, as with `eq`). */
  op: z.enum(["eq", "neq", "in", "contains", "startsWith", "exists", "gt", "lt"]),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]).optional(),
});
export type Condition = z.infer<typeof condition>;

export const action = z.object({
  /** One of the catalog's actions. */
  type: z.string().max(80),
  /** The action's settings; `{path}` placeholders in strings are filled from the event, `{last.x}` from the previous action's result. */
  params: z.record(z.string(), z.unknown()),
});
export type RuleAction = z.infer<typeof action>;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
/**
 * When a rule with a schedule or date trigger runs. Schedules: `every` day,
 * week (`days`: 0 Monday … 6 Sunday) or month (`days`: 1–31) at `time`.
 * Date triggers: `offsetDays` from the record's date (-3: three days
 * before, 2: two days after) at `time`. In the rules module's time zone.
 */
export const timing = z.object({
  every: z.enum(["day", "week", "month"]).optional(),
  days: z.array(z.number().int().min(0).max(31)).max(31).optional(),
  time: time.optional(),
  offsetDays: z.number().int().min(-365).max(365).optional(),
});
export type Timing = z.infer<typeof timing>;

const runStatus = z.enum(["ok", "failed", "skipped"]);

export const ruleDto = z.object({
  id: z.number(),
  name: z.string(),
  enabled: z.boolean(),
  trigger: z.string(),
  timing,
  conditions: z.array(condition),
  actions: z.array(action),
  /** Failures in a row; the rule switches itself off at the limit. */
  failures: z.number(),
  /** The latest runs' outcomes, newest first (up to 20). */
  recent: z.array(runStatus),
  createdBy: z.number().nullable(),
  updatedAt: z.string(),
});
export type Rule = z.infer<typeof ruleDto>;

export const runDto = z.object({
  id: z.number(),
  ruleId: z.number(),
  eventId: z.string(),
  status: runStatus,
  error: z.string().nullable(),
  createdAt: z.string(),
});

/** Where a trigger or action comes from: a module's contract id, `"app"` (the app's own) or `"rules"` (schedules). */
const source = z.string();
export const catalogTrigger = automationTrigger.extend({ kind: z.enum(["event", "date", "schedule"]), source });
export type CatalogTrigger = z.infer<typeof catalogTrigger>;
export const catalogAction = automationAction.extend({ source });
export type CatalogAction = z.infer<typeof catalogAction>;
export const catalogDto = z.object({ triggers: z.array(catalogTrigger), actions: z.array(catalogAction) });
export type Catalog = z.infer<typeof catalogDto>;

export const upcomingDto = z.object({
  ruleId: z.number(),
  /** When it runs. */
  at: z.string(),
  /** Date triggers: how many records it runs for then. */
  count: z.number().optional(),
});
export type Upcoming = z.infer<typeof upcomingDto>;

/** Props of `RecordRules`: the rules that name one record, then those acting on every record of its kind. */
export interface RecordRulesProps {
  /** The record, `type:id` (`project:4`, `client:9`). */
  record: string;
  /** A heading over the list; none by default. */
  title?: string;
}

const ruleInput = {
  name: z.string().trim().min(1).max(120),
  trigger: z.string().max(80),
  timing: timing.optional(),
  conditions: z.array(condition).max(20),
  actions: z.array(action).min(1).max(10),
};
const language = z.string().regex(/^[a-z]{2,3}$/);

/**
 * Automation: "when a file is attached to a client, email the client",
 * "every Monday at 8, send me a digest", "two days after a task was due,
 * remind its assignee". Triggers and actions come from the modules (their
 * `automation` query, see `@hakeee/module-kit/automation`) and from the app;
 * admins combine them into rules. Rules run as the org's automation account,
 * not as whoever caused the event, once per event; each action's result is
 * there for the next (`{last.text}`); they keep a log and switch themselves
 * off after repeated failures.
 */
export const rulesContract = defineContract({
  id: "rules",
  /** Writing, switching and removing rules: they run as the org's own account, so whoever writes one can do what it can. */
  actions: ["manage"],
  version: 2,
  queries: {
    /** Every trigger and action on offer, in `language` (default English). */
    catalog: { input: z.object({ language: language.optional() }), output: catalogDto, vault: false },
    list: { input: z.object({}), output: z.array(ruleDto), vault: false },
    runs: { input: z.object({ ruleId: z.number(), limit: z.number().int().min(1).max(500).optional() }), output: z.array(runDto), vault: false },
    /** When schedule and date rules run next, within `days` (default 7). */
    upcoming: { input: z.object({ days: z.number().int().min(1).max(31).optional() }), output: z.array(upcomingDto), vault: false },
    /**
     * Records to pick in the editor, or labels for refs: asks every source
     * with a `lookup` query (`@hakeee/module-kit/records`) as the caller.
     */
    lookup: { input: lookupInput, output: z.array(lookupItem), vault: false },
    /**
     * The rules about a record. `match: "record"`: a condition or an action
     * param holds `ref` itself, or its id under the type's name (`project:
     * "4"`, `projectId eq 4` for `project:4`). `match: "kind"`: the rule acts
     * on every record of the kind: its trigger has a field holding that kind
     * (`ref: "project"`, or kind `ref`) and no condition on it leaves this
     * record out ("when a file is attached to a client").
     */
    about: {
      input: z.object({ ref: z.string().regex(/^[a-z][\w-]*:[^\s:]+$/i) }),
      output: z.array(ruleDto.extend({ match: z.enum(["record", "kind"]) })),
      vault: false,
    },
  },
  commands: {
    /** Needs `rules:manage`, as do `setEnabled` and `remove`. */
    save: { input: z.object({ id: z.number().optional(), ...ruleInput }), output: ruleDto, vault: false },
    setEnabled: { input: z.object({ id: z.number(), enabled: z.boolean() }), output: ruleDto, vault: false },
    remove: { input: z.object({ id: z.number() }), output: z.object({ removed: z.boolean() }), vault: false },
    /**
     * Runs the schedule and date rules that came due since the last tick,
     * in every org. `createRulesServer({ tickMs })` calls it on a timer
     * while the server runs; tests call it with the clock moved on.
     */
    tick: { input: z.object({}), output: z.object({ fired: z.number() }), vault: false, serverOnly: true },
  },
  components: {
    /** The rules that mention one record, as flows with their latest runs, linking to the rules page. From `@hakeee/module-rules/web`. */
    RecordRules: component<RecordRulesProps>(),
  },
  pages: {
    /** The org's rules: write them from the catalog, switch them on and off, see their runs and what's coming. From `@hakeee/module-rules/web`. */
    rules: { path: "/rules", params: z.object({}) },
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["list", "runs", "upcoming", "about"] },
  },
});
