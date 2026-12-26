import { OperationError, type AnyContract } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, json, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import type { AutomateInput, AutomationCatalog, AutomationDueInput, AutomationField, AutomationParam } from "@hakeee/module-kit/automation";
import type { LookupInput, LookupItem } from "@hakeee/module-kit/records";
import { addDays, todayIn, weekdayOf, zonedToUtc } from "@hakeee/schedule";
import { and, desc, eq } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { rulesContract, type Catalog, type CatalogTrigger, type Condition, type Rule, type RuleAction, type Timing, type Upcoming } from "./contract.js";
import { unknownPlaceholders } from "./placeholders.js";
import * as schema from "./schema.js";

const { rulesRule, rulesRun } = schema;
type Row = typeof rulesRule.$inferSelect;
type Payload = Record<string, unknown>;

/** A trigger the app wires up itself: an event of one of its own modules, or a date on its records (`DateTriggerDef`). Modules offer theirs through `automation`. */
export type TriggerDef<P = any> = EventTriggerDef<P> | DateTriggerDef;

/** An event of one of the app's own modules. */
export interface EventTriggerDef<P = any> {
  kind?: "event";
  label: string;
  contract: AnyContract;
  event: string;
  /** Fields of the payload rules may test, for the editor. */
  fields?: readonly (string | AutomationField)[];
  /** The org the event happened in. Default: the payload's `orgId`, else the org of the call that emitted it. */
  orgOf?: (payload: P) => number;
  /** A stable id per event occurrence, so a rule runs once per event even if it's delivered twice. */
  eventId: (payload: P) => string;
}

/**
 * A date on the app's records ("2 days before a lesson", "on a client's
 * anniversary"): rules pick an offset and a time, and `due` says which
 * records fall on the dates asked about, like a module's `automationDue`.
 */
export interface DateTriggerDef {
  kind: "date";
  label: string;
  fields?: readonly (string | AutomationField)[];
  /** Payload fields that make one record unique (with the date). */
  idFrom: readonly string[];
  /** The records on these dates (`YYYY-MM-DD`) in the org, as `call` (the org's automation account), each with its `date`. */
  due: (call: Caller, dates: readonly string[], orgId: number) => readonly Payload[] | Promise<readonly Payload[]>;
}

/** An action the app offers itself. Modules offer theirs through `automation`. */
export interface ActionDef {
  label: string;
  /** Plain names are text params. */
  params?: readonly (string | AutomationParam)[];
  /** What the result holds, for the next actions (`{last.x}`). */
  returns?: readonly AutomationField[];
  /** Runs as the org's service actor; throw to fail the run. A returned object is the next actions' `last`. */
  run: (
    actor: Caller,
    params: Readonly<Record<string, unknown>>,
    payload: unknown,
    context: { orgId: number; ruleId: number },
  ) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
}

export interface RulesOptions extends ModuleOptions {
  /**
   * Automation sources: contracts with an `automation` query (and an
   * `automate` command when they offer actions, an `automationDue` query for
   * date triggers), see `@hakeee/module-kit/automation`. Their triggers and
   * actions show up as `<contract id>.<key>`.
   */
  automation?: readonly AnyContract[];
  /** More record sources for pickers and labels (the app's own, like clients), beside the automation sources that have a `lookup` query. */
  lookup?: readonly AnyContract[];
  /** The app's own triggers, beside the modules'. */
  triggers?: Readonly<Record<string, TriggerDef>>;
  /** The app's own actions, beside the modules'. */
  actions?: Readonly<Record<string, ActionDef>>;
  /** The account rules act as in an org (like booking's act-as admin): its IAM decides what actions may do. */
  actorOf: (orgId: number) => Caller | null | Promise<Caller | null>;
  /** Failures in a row before a rule switches off. Default 3. */
  maxFailures?: number;
  /** Told when a rule switches itself off (e.g. email the org's owner). */
  onDisabled?: (rule: Rule, orgId: number, error: string) => void | Promise<void>;
  /** The time zone of schedules and date triggers. Default `"UTC"`. */
  timeZone?: string;
  /** The language actions write in (AI drafts, labels), per org. Default English. */
  language?: (orgId: number) => string;
  /** How often the server checks for schedule and date rules that came due. Default every minute; 0 turns it off (call `tick` yourself). */
  tickMs?: number;
  /** After downtime, schedules and date triggers catch up this far back at most. Default two days. */
  catchUpMs?: number;
}

const at = (payload: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), payload);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The payload's value as compared with the condition's: a timestamp as its day when the condition names a day. */
const comparable = (v: unknown, value: Condition["value"]) => (typeof value === "string" && DAY.test(value) && typeof v === "string" ? v.slice(0, 10) : v);
/** Above (1), below (-1) or neither (0, also for things that don't compare): numbers by value, days in order. */
function order(v: unknown, value: Condition["value"]): number {
  const x = comparable(v, value);
  if (typeof x === "number" && typeof value === "number") return Math.sign(x - value);
  if (typeof x === "string" && typeof value === "string" && DAY.test(value) && DAY.test(x)) return x < value ? -1 : x > value ? 1 : 0;
  return 0;
}

/** Whether every condition holds for the payload. */
export function matches(conditions: readonly Condition[], payload: unknown): boolean {
  return conditions.every((c) => {
    const v = at(payload, c.path);
    switch (c.op) {
      case "exists":
        return v !== undefined && v !== null && v !== "";
      case "eq":
        return comparable(v, c.value) === c.value;
      case "neq":
        return comparable(v, c.value) !== c.value;
      case "gt":
        return order(v, c.value) > 0;
      case "lt":
        return order(v, c.value) < 0;
      case "in":
        return Array.isArray(c.value) && (c.value as unknown[]).includes(v);
      case "contains":
        // A list holds the value: ids typed as text ("3") match numbers (3).
        return Array.isArray(v)
          ? v.some((x) => x === c.value || (c.value !== undefined && !Array.isArray(c.value) && String(x) === String(c.value)))
          : typeof v === "string" && typeof c.value === "string" && v.toLowerCase().includes(c.value.toLowerCase());
      case "startsWith":
        return typeof v === "string" && typeof c.value === "string" && v.startsWith(c.value);
    }
  });
}

/**
 * `{path}` placeholders in string params, filled from the payload. A param
 * that is just one placeholder takes the value as it is (a number, a list of
 * people); inside text, values become text (lists joined with commas).
 * Unknown placeholders stay as they are.
 */
/**
 * Whether a rule names a record: a condition or action param holds `ref`
 * (`project:4`), or the bare id under the type's name: a param `project`
 * with "4", a condition on `projectId` or `project.id` equal to 4.
 */
export function mentions(rule: { conditions: readonly Condition[]; actions: readonly RuleAction[] }, ref: string): boolean {
  const [type, id] = [ref.slice(0, ref.indexOf(":")), ref.slice(ref.indexOf(":") + 1)];
  const named = (key: string) => {
    const last = key.split(".").slice(-2).join(".").toLowerCase();
    const t = type.toLowerCase();
    return last === t || last === `${t}id` || last === `${t}.id` || last.endsWith(`.${t}`) || last.endsWith(`.${t}id`);
  };
  const holds = (v: unknown, key: string): boolean =>
    Array.isArray(v) ? v.some((x) => holds(x, key)) : v === ref || (named(key) && (typeof v === "string" || typeof v === "number") && String(v) === id);
  return (
    rule.conditions.some((c) => c.op !== "exists" && c.op !== "neq" && holds(c.value, c.path)) ||
    rule.actions.some((a) => Object.entries(a.params).some(([k, v]) => holds(v, k)))
  );
}

/**
 * Whether a rule acts on every record of `ref`'s kind: its trigger has a
 * field holding that kind (`ref: "client"`, the bare id; or kind `ref`
 * without a type, any record) and no condition on that field, or on the
 * `<field>Type` beside it (files' `refType`), leaves the record out. Its
 * other conditions may still decide per event.
 */
export function coversKind(rule: { conditions: readonly Condition[] }, fields: readonly AutomationField[], ref: string): boolean {
  const [type, id] = [ref.slice(0, ref.indexOf(":")), ref.slice(ref.indexOf(":") + 1)];
  return fields.some((f) => {
    const holdsKind = f.ref ? f.ref === type : f.kind === "ref";
    if (!holdsKind) return false;
    const value = f.kind === "ref" ? ref : /^\d+$/.test(id) ? Number(id) : id;
    const typePath = `${f.path}Type`;
    const payload = {};
    for (const [path, v] of [
      [f.path, value],
      [typePath, type],
    ] as const) {
      const keys = path.split(".");
      let node: Record<string, unknown> = payload;
      for (const k of keys.slice(0, -1)) node = (node[k] ??= {}) as Record<string, unknown>;
      node[keys.at(-1)!] = v;
    }
    return matches(
      rule.conditions.filter((c) => c.path === f.path || c.path === typePath),
      payload,
    );
  });
}

export function fill(params: Readonly<Record<string, unknown>>, payload: unknown): Record<string, unknown> {
  const text = (v: unknown) => (Array.isArray(v) ? v.join(", ") : typeof v === "object" && v !== null ? JSON.stringify(v) : String(v));
  const sub = (v: unknown): unknown => {
    if (typeof v === "string") {
      const whole = /^\{([\w.]+)\}$/.exec(v);
      if (whole) {
        const value = at(payload, whole[1]!);
        return value === undefined ? v : value;
      }
      return v.replace(/\{([\w.]+)\}/g, (match, path: string) => {
        const value = at(payload, path);
        return value === undefined || value === null ? match : text(value);
      });
    }
    return Array.isArray(v) ? v.map(sub) : v;
  };
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, sub(v)]));
}

/** The times a schedule or date rule comes due in (from, to], with the local date each one is on. */
export function dueTimes(timing: Timing, kind: "schedule" | "date", from: number, to: number, timeZone: string): { date: string; at: number }[] {
  const time = timing.time ?? "08:00";
  const out: { date: string; at: number }[] = [];
  const last = todayIn(timeZone, to);
  for (let d = todayIn(timeZone, from), n = 0; d <= last && n < 400; d = addDays(d, 1), n++) {
    if (kind === "schedule") {
      const days = timing.days ?? [];
      const on =
        timing.every === "day" ||
        (timing.every === "week" && days.includes(weekdayOf(d))) ||
        (timing.every === "month" && days.includes(Number(d.slice(8, 10))));
      if (!on) continue;
    }
    const when = zonedToUtc(d, time, timeZone);
    if (when > from && when <= to) out.push({ date: d, at: when });
  }
  return out;
}

const SCHEDULE = "rules.schedule";
const scheduleTrigger = (lang: string): CatalogTrigger => ({
  key: SCHEDULE,
  label: lang === "cs" ? "Podle plánu" : "On a schedule",
  kind: "schedule",
  fields: [
    { path: "date", label: lang === "cs" ? "Datum" : "Date", kind: "date" as const },
    { path: "at", label: lang === "cs" ? "Čas" : "Time" },
  ],
  idFrom: ["date"],
  source: "rules",
});

type SourceClient = {
  queries: {
    automation(call: Caller, input: { language: string }): Promise<AutomationCatalog>;
    automationDue(call: Caller, input: AutomationDueInput): Promise<Payload[]>;
  };
  commands: { automate(call: Caller, input: AutomateInput): Promise<{ result?: Record<string, unknown> }> };
};

export function createRulesServer(options: RulesOptions) {
  const { orgOf, now } = resolveOptions(options);
  const maxFailures = options.maxFailures ?? 3;
  const timeZone = options.timeZone ?? "UTC";
  const catchUpMs = options.catchUpMs ?? 2 * 86_400_000;
  const appTriggers = options.triggers ?? {};
  const appActions = options.actions ?? {};
  const sources = new Map<string, AnyContract>();
  for (const c of options.automation ?? []) {
    const ops = c as { queries?: object; commands?: object };
    if (!("automation" in (ops.queries ?? {}))) throw new Error(`automation source "${c.id}" has no automation query`);
    sources.set(c.id, c);
  }
  const appEvents = Object.entries(appTriggers).flatMap(([key, t]) => (t.kind === "date" ? [] : [[key, t] as const]));
  const appDates = new Map(Object.entries(appTriggers).flatMap(([key, t]) => (t.kind === "date" ? [[key, t] as const] : [])));
  const lookups = [...new Set([...sources.values(), ...(options.lookup ?? [])])].filter((c) => "lookup" in ((c as { queries?: object }).queries ?? {}));
  const contracts = [...new Set([...appEvents.map(([, t]) => t.contract), ...sources.values(), ...lookups])];
  const languageOf = (orgId: number) => options.language?.(orgId) ?? "en";

  return defineServerModule({
    contract: rulesContract,
    requires: contracts as unknown as readonly [],
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const source = (c: AnyContract) => (ctx.use as unknown as (c: AnyContract) => SourceClient)(c);

      const recentOf = (ruleId: number) =>
        db
          .select({ status: rulesRun.status })
          .from(rulesRun)
          .where(eq(rulesRun.ruleId, ruleId))
          .orderBy(desc(rulesRun.id))
          .limit(20)
          .all()
          .map((r) => r.status);
      const toDto = (r: Row): Rule => ({
        id: r.id,
        name: r.name,
        enabled: r.enabled,
        trigger: r.trigger,
        timing: json(r.timing, {}),
        conditions: json(r.conditions, []),
        actions: json(r.actions, []),
        failures: r.failures,
        recent: recentOf(r.id),
        createdBy: r.createdBy,
        updatedAt: iso(r.updatedAt),
      });
      const ruleFor = (call: Caller, id: number) => {
        const r = db
          .select()
          .from(rulesRule)
          .where(and(eq(rulesRule.id, id), eq(rulesRule.orgId, orgOf(call))))
          .get();
        if (!r) throw new OperationError(404, "no such rule");
        return r;
      };

      // --- the catalog --------------------------------------------------------------

      const toField = (f: string | AutomationField): AutomationField => (typeof f === "string" ? { path: f, label: f } : f);
      const toParam = (p: string | AutomationParam): AutomationParam => (typeof p === "string" ? { key: p, label: p, kind: "text" } : p);

      /** Everything on offer to `call`, in `lang`. A source that fails is left out. */
      async function catalogFor(call: Caller, lang: string): Promise<Catalog> {
        const triggers: Catalog["triggers"] = [scheduleTrigger(lang)];
        const actions: Catalog["actions"] = [];
        for (const [key, t] of Object.entries(appTriggers))
          triggers.push({
            key,
            label: t.label,
            kind: t.kind === "date" ? "date" : "event",
            fields: (t.fields ?? []).map(toField),
            idFrom: t.kind === "date" ? [...t.idFrom] : ["_"],
            source: "app",
          });
        for (const [id, c] of sources) {
          let cat: AutomationCatalog;
          try {
            cat = await source(c).queries.automation(call, { language: lang });
          } catch {
            continue;
          }
          for (const t of cat.triggers) triggers.push({ ...t, key: `${id}.${t.key}`, source: id });
          for (const a of cat.actions) actions.push({ ...a, key: `${id}.${a.key}`, source: id });
        }
        for (const [key, a] of Object.entries(appActions))
          actions.push({ key, label: a.label, params: (a.params ?? []).map(toParam), returns: [...(a.returns ?? [])], source: "app" });
        return { triggers, actions };
      }

      // What a source says about its triggers (kind, idFrom) doesn't depend on who asks: kept once per source.
      const staticCatalogs = new Map<string, Promise<AutomationCatalog>>();
      const sourceTrigger = async (key: string, call: Caller) => {
        const dot = key.indexOf(".");
        const c = sources.get(key.slice(0, dot));
        if (!c) return undefined;
        let cat = staticCatalogs.get(c.id);
        if (!cat) {
          cat = source(c).queries.automation(call, { language: "en" });
          staticCatalogs.set(c.id, cat);
          cat.catch(() => staticCatalogs.delete(c.id));
        }
        const t = (await cat).triggers.find((x) => x.key === key.slice(dot + 1));
        return t && { contract: c, trigger: t };
      };

      /** The trigger's kind, or undefined when nobody offers it any more. */
      const kindOf = async (key: string, call: Caller): Promise<"event" | "date" | "schedule" | undefined> =>
        key === SCHEDULE
          ? "schedule"
          : appTriggers[key]
            ? appTriggers[key].kind === "date"
              ? "date"
              : "event"
            : (await sourceTrigger(key, call).catch(() => undefined))?.trigger.kind;

      /** Checks a rule against what's on offer; fills in timing defaults. */
      async function validate(call: Caller, trigger: string, timing: Timing | undefined, actions: readonly RuleAction[]): Promise<Timing> {
        const catalog = await catalogFor(call, "en");
        const t = catalog.triggers.find((x) => x.key === trigger);
        if (!t) throw new OperationError(400, `unknown trigger "${trigger}"`);
        for (const a of actions) if (!catalog.actions.some((x) => x.key === a.type)) throw new OperationError(400, `unknown action "${a.type}"`);
        const missing = unknownPlaceholders(catalog, trigger, actions)[0];
        if (missing)
          throw new OperationError(400, `action ${missing.action + 1} uses {${missing.placeholder}}, which the event and earlier actions don't provide`);
        if (t.kind === "schedule") {
          const every = timing?.every;
          if (!every) throw new OperationError(400, "a schedule needs `every`");
          const days = [...new Set(timing?.days ?? [])].sort((a, b) => a - b);
          if (every === "week" && (days.length === 0 || days.some((d) => d > 6))) throw new OperationError(400, "a weekly schedule needs days 0–6");
          if (every === "month" && (days.length === 0 || days.some((d) => d < 1))) throw new OperationError(400, "a monthly schedule needs days 1–31");
          return { every, ...(every === "day" ? {} : { days }), time: timing?.time ?? "08:00" };
        }
        if (t.kind === "date") return { offsetDays: timing?.offsetDays ?? 0, time: timing?.time ?? "08:00" };
        return {};
      }

      // --- running ------------------------------------------------------------------

      async function act(type: string, actor: Caller, params: Record<string, unknown>, payload: Payload, orgId: number, ruleId: number) {
        const own = appActions[type];
        if (own) return (await own.run(actor, params, payload, { orgId, ruleId })) ?? undefined;
        const dot = type.indexOf(".");
        const c = sources.get(type.slice(0, dot));
        if (!c) throw new Error(`the action "${type}" isn't offered any more`);
        const { result } = await source(c).commands.automate(actor, { action: type.slice(dot + 1), params, payload, language: languageOf(orgId), ruleId });
        return result;
      }

      /** Runs one rule for one occurrence, once: the unique (rule, event) row claims it before anything runs. */
      async function fire(rule: Row, actor: Caller | null, orgId: number, payload: Payload, eventId: string) {
        const dto = toDto(rule);
        const claimed = db
          .insert(rulesRun)
          .values({ ruleId: rule.id, orgId, eventId, status: "skipped", createdAt: now() })
          .onConflictDoNothing()
          .returning()
          .get();
        if (!claimed || !matches(dto.conditions, payload)) return false;
        try {
          if (!actor) throw new Error("this org has no account for automation to act as");
          // Each action's result is the next ones' `last` (and all of them `steps`).
          const steps: Record<string, unknown>[] = [];
          let state: Payload = { ...payload, steps };
          for (const a of dto.actions) {
            const result = await act(a.type, actor, fill(a.params, state), state, orgId, rule.id);
            if (result) {
              steps.push(result);
              state = { ...state, steps, last: result };
            }
          }
          db.update(rulesRun).set({ status: "ok" }).where(eq(rulesRun.id, claimed.id)).run();
          if (rule.failures) db.update(rulesRule).set({ failures: 0 }).where(eq(rulesRule.id, rule.id)).run();
        } catch (error) {
          const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
          db.update(rulesRun).set({ status: "failed", error: message }).where(eq(rulesRun.id, claimed.id)).run();
          const failures = rule.failures + 1;
          const disable = failures >= maxFailures;
          db.update(rulesRule)
            .set({ failures, ...(disable ? { enabled: false } : {}) })
            .where(eq(rulesRule.id, rule.id))
            .run();
          if (disable) await options.onDisabled?.({ ...dto, failures, enabled: false }, orgId, message);
        }
        return true;
      }

      const enabledRules = (orgId: number, trigger: string) =>
        db
          .select()
          .from(rulesRule)
          .where(and(eq(rulesRule.orgId, orgId), eq(rulesRule.trigger, trigger), eq(rulesRule.enabled, true)))
          .all();
      const orgIn = (payload: unknown, call: Caller) => {
        const id = at(payload, "orgId");
        return typeof id === "number" ? id : orgOf(call);
      };
      const idOf = (idFrom: readonly string[], payload: unknown) => idFrom.map((p) => String(at(payload, p) ?? "")).join(":");

      async function onSourceEvent(key: string, call: Caller, payload: Payload) {
        const orgId = orgIn(payload, call);
        const rules = enabledRules(orgId, key);
        if (!rules.length) return;
        const actor = await options.actorOf(orgId);
        const found = await sourceTrigger(key, actor ?? call);
        if (!found || found.trigger.kind !== "event") return;
        for (const rule of rules) await fire(rule, actor, orgId, payload, idOf(found.trigger.idFrom, payload));
      }

      async function onAppEvent(key: string, call: Caller, payload: Payload) {
        const trigger = appTriggers[key] as EventTriggerDef;
        const orgId = trigger.orgOf ? trigger.orgOf(payload) : orgIn(payload, call);
        const rules = enabledRules(orgId, key);
        if (!rules.length) return;
        const actor = await options.actorOf(orgId);
        for (const rule of rules) await fire(rule, actor, orgId, payload, trigger.eventId(payload));
      }

      type Due = { rule: Row; at: number; payload: Payload; eventId: string };
      /** The occurrences of a schedule or date rule in (from, to], as `call`. */
      async function occurrences(rule: Row, kind: "schedule" | "date", call: Caller, from: number, to: number): Promise<Due[]> {
        const timing = json<Timing>(rule.timing, {});
        const times = dueTimes(timing, kind, from, to, timeZone);
        if (!times.length) return [];
        if (kind === "schedule") return times.map((t) => ({ rule, at: t.at, payload: { orgId: rule.orgId, date: t.date, at: iso(t.at) }, eventId: t.date }));
        const offset = timing.offsetDays ?? 0;
        const byRecordDate = new Map(times.map((t) => [addDays(t.date, -offset), t.at]));
        const dates = [...byRecordDate.keys()];
        let payloads: readonly Payload[];
        let idFrom: readonly string[];
        const app = appDates.get(rule.trigger);
        if (app) {
          payloads = await app.due(call, dates, rule.orgId);
          idFrom = app.idFrom;
        } else {
          const found = await sourceTrigger(rule.trigger, call);
          if (!found) return [];
          const key = rule.trigger.slice(rule.trigger.indexOf(".") + 1);
          payloads = await source(found.contract).queries.automationDue(call, { trigger: key, dates });
          idFrom = found.trigger.idFrom;
        }
        return payloads.flatMap((p) => {
          const when = byRecordDate.get(String(p.date));
          return when === undefined
            ? []
            : [{ rule, at: when, payload: { orgId: rule.orgId, ...p, at: iso(when) }, eventId: `${idOf(idFrom, p)}@${String(p.date)}` }];
        });
      }

      let ticking: Promise<number> | undefined;
      /** Runs every schedule and date rule that came due since it was last checked. */
      async function tick(): Promise<number> {
        const time = now();
        let fired = 0;
        const rules = db.select().from(rulesRule).where(eq(rulesRule.enabled, true)).all();
        const actors = new Map<number, Promise<Caller | null>>();
        for (const rule of rules) {
          let actorP = actors.get(rule.orgId);
          if (!actorP) actors.set(rule.orgId, (actorP = Promise.resolve(options.actorOf(rule.orgId))));
          const actor = await actorP;
          const kind = await kindOf(rule.trigger, actor ?? { userId: 0, sessionId: "rules", orgId: rule.orgId });
          if (kind !== "schedule" && kind !== "date") continue;
          const from = Math.max(rule.checkedAt ?? rule.createdAt, time - catchUpMs);
          if (from < time) {
            if (!actor && kind === "date") continue; // nobody to look the records up as: try again later
            let due: Due[];
            try {
              due = await occurrences(rule, kind, actor ?? { userId: 0, sessionId: "rules", orgId: rule.orgId }, from, time);
            } catch {
              continue; // the source is down: try again on the next tick
            }
            for (const d of due.sort((a, b) => a.at - b.at)) if (await fire(rule, actor, rule.orgId, d.payload, d.eventId)) fired++;
          }
          db.update(rulesRule).set({ checkedAt: time }).where(eq(rulesRule.id, rule.id)).run();
        }
        return fired;
      }
      const tickOnce = () => (ticking ??= tick().finally(() => (ticking = undefined)));

      // Subscriptions: every event of every source (the catalog says which are triggers), and the app's own triggers.
      const on = ctx.on as unknown as (c: AnyContract, e: string, h: (call: Caller, p: Payload) => Promise<void>) => void;
      for (const [id, c] of sources) {
        for (const event of Object.keys((c as { events?: object }).events ?? {}))
          on(c, event, (call, payload) => onSourceEvent(`${id}.${event}`, call, payload));
      }
      for (const [key, t] of appEvents) on(t.contract, t.event, (call, payload) => onAppEvent(key, call, payload));

      const tickMs = options.tickMs ?? 60_000;
      if (tickMs > 0) {
        ctx.routes((app) => {
          const timer = setInterval(() => void tickOnce().catch((error: unknown) => app.log.error({ err: error }, "rules: tick failed")), tickMs);
          timer.unref();
          app.addHook("onClose", async () => clearInterval(timer));
        });
      }

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select({ id: rulesRule.id }).from(rulesRule).where(eq(rulesRule.createdBy, userId)).all().length;
          return n ? { rulesCreated: n } : undefined;
        },
        erase: (_call, userId) => ({ anonymized: db.update(rulesRule).set({ createdBy: null }).where(eq(rulesRule.createdBy, userId)).run().changes }),
      });

      const requireManage = async (call: Caller) => {
        if (!(await ctx.can(call, "rules:manage"))) throw new OperationError(403, "changing rules needs rules:manage");
      };

      return {
        queries: {
          catalog: (call, { language }) => catalogFor(call, language ?? "en"),
          list: (call) =>
            db
              .select()
              .from(rulesRule)
              .where(eq(rulesRule.orgId, orgOf(call)))
              .all()
              .map(toDto),
          lookup: async (call, input) => {
            const found = await Promise.all(
              lookups.map((c) =>
                (ctx.use as unknown as (c: AnyContract) => { queries: { lookup: (call: Caller, i: LookupInput) => Promise<LookupItem[]> } })(c)
                  .queries.lookup(call, input)
                  .catch(() => [] as LookupItem[]),
              ),
            );
            return found.flat().slice(0, input.refs ? 100 : (input.limit ?? 10));
          },
          about: async (call, { ref }) => {
            const triggers = new Map((await catalogFor(call, "en")).triggers.map((t) => [t.key, t.fields]));
            return db
              .select()
              .from(rulesRule)
              .where(eq(rulesRule.orgId, orgOf(call)))
              .all()
              .map(toDto)
              .flatMap((r) => {
                const match: "record" | "kind" | null = mentions(r, ref) ? "record" : coversKind(r, triggers.get(r.trigger) ?? [], ref) ? "kind" : null;
                return match ? [{ ...r, match }] : [];
              });
          },
          runs: (call, { ruleId, limit = 100 }) => {
            ruleFor(call, ruleId);
            return db
              .select()
              .from(rulesRun)
              .where(eq(rulesRun.ruleId, ruleId))
              .orderBy(desc(rulesRun.id))
              .limit(limit)
              .all()
              .map((r) => ({ id: r.id, ruleId: r.ruleId, eventId: r.eventId, status: r.status, error: r.error, createdAt: iso(r.createdAt) }));
          },
          upcoming: async (call, { days = 7 }) => {
            const time = now();
            const out: Upcoming[] = [];
            const rules = db
              .select()
              .from(rulesRule)
              .where(and(eq(rulesRule.orgId, orgOf(call)), eq(rulesRule.enabled, true)))
              .all();
            for (const rule of rules) {
              const kind = await kindOf(rule.trigger, call);
              if (kind !== "schedule" && kind !== "date") continue;
              const due = await occurrences(rule, kind, call, time, time + days * 86_400_000).catch(() => []);
              const conditions = json<Condition[]>(rule.conditions, []);
              if (kind === "schedule") for (const d of due) out.push({ ruleId: rule.id, at: iso(d.at) });
              else {
                const counts = new Map<number, number>();
                for (const d of due) if (matches(conditions, d.payload)) counts.set(d.at, (counts.get(d.at) ?? 0) + 1);
                for (const [when, count] of counts) out.push({ ruleId: rule.id, at: iso(when), count });
              }
            }
            return out.sort((a, b) => a.at.localeCompare(b.at)).slice(0, 100);
          },
        },
        commands: {
          save: async (call, { id, name, trigger, timing, conditions, actions }) => {
            await requireManage(call);
            const checked = await validate(call, trigger, timing, actions);
            const time = now();
            const values = {
              name,
              trigger,
              timing: JSON.stringify(checked),
              conditions: JSON.stringify(conditions),
              actions: JSON.stringify(actions),
              updatedAt: time,
              // Schedules start from now: saving never runs what was due before.
              checkedAt: time,
            };
            const row =
              id === undefined
                ? db
                    .insert(rulesRule)
                    .values({ orgId: orgOf(call), createdBy: call.userId, createdAt: time, ...values })
                    .returning()
                    .get()
                : (ruleFor(call, id), db.update(rulesRule).set(values).where(eq(rulesRule.id, id)).returning().get());
            await ctx.emit(call, "changed", {});
            return toDto(row);
          },
          setEnabled: async (call, { id, enabled }) => {
            await requireManage(call);
            ruleFor(call, id);
            const row = db
              .update(rulesRule)
              .set({ enabled, ...(enabled ? { failures: 0, checkedAt: now() } : {}), updatedAt: now() })
              .where(eq(rulesRule.id, id))
              .returning()
              .get();
            await ctx.emit(call, "changed", {});
            return toDto(row);
          },
          remove: async (call, { id }) => {
            await requireManage(call);
            ruleFor(call, id);
            db.delete(rulesRule).where(eq(rulesRule.id, id)).run();
            await ctx.emit(call, "changed", {});
            return { removed: true };
          },
          tick: async () => ({ fired: await tickOnce() }),
        },
      };
    },
  });
}
