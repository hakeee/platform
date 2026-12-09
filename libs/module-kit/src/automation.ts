/**
 * Automation sources: a module that offers rules something to react to, or
 * something to do, declares two server-only operations in its contract and
 * the rules module finds them (`createRulesServer({ automation: [contracts] })`),
 * the way the ai module finds context sources.
 *
 * ```ts
 * queries:  { automation: automationQuery, automationDue: automationDueQuery }   // automationDue only with date triggers
 * commands: { automate: automateCommand }
 * ```
 *
 * - **Triggers** are the module's own events (`kind: "event"`, the key is
 *   the event's name) or dates on its records (`kind: "date"`: "3 days
 *   before a task is due"; rules asks `automationDue` for the records on a
 *   date). Every trigger payload carries `orgId`, and `idFrom` names the
 *   payload fields that make one occurrence unique, so a rule runs once per
 *   occurrence.
 * - **Actions** have typed params, so the rules editor shows a person
 *   picker or a list instead of a text box. String params may hold
 *   `{field}` placeholders, filled from the event before `automate` runs.
 *   An action may return a result, which the rule's next actions read as
 *   `{last.<field>}` (an AI draft, then an email with `{last.text}`).
 *
 * `defineAutomation` builds both operations' handlers from one description.
 */
import { z } from "zod";

/** What a param holds; decides the editor's field and how the value is checked. */
export const paramKind = z.enum([
  "text", // one line
  "longText", // several lines
  "number",
  "boolean",
  "person", // a user id
  "people", // user ids
  "choice", // one of `choices`
  "date", // a day, `YYYY-MM-DD` (a field may hold a timestamp: conditions compare its day)
  "ref", // a record, `type:id`
  "language", // a language code
]);
export type ParamKind = z.infer<typeof paramKind>;

export const automationParam = z.object({
  key: z.string(),
  label: z.string(),
  kind: paramKind,
  required: z.boolean().optional(),
  /** For `choice`: the values to pick from (in the caller's org and language). */
  choices: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  /** The record type it holds, picked by searching the modules' `lookup` (`@hakeee/module-kit/records`): the whole ref for kind `ref`, else the bare id. */
  ref: z.string().optional(),
  help: z.string().optional(),
});
export type AutomationParam = z.infer<typeof automationParam>;

/**
 * A payload field rules can test in conditions or fill into params; `kind`
 * lets the editor offer it for params of that kind ("the task's assignee"
 * for a person) and pick a condition's value (a person, yes/no); `choices`
 * are the values it can hold (a project, a priority), shown as a list.
 */
export const automationField = z.object({
  path: z.string(),
  label: z.string(),
  kind: paramKind.optional(),
  choices: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
  /** The record type it holds (see `automationParam.ref`): a condition's value is then searched for, and shown by name. */
  ref: z.string().optional(),
});
export type AutomationField = z.infer<typeof automationField>;

export const automationTrigger = z.object({
  key: z.string(),
  label: z.string(),
  kind: z.enum(["event", "date"]),
  fields: z.array(automationField),
  /** Payload fields that make one occurrence unique (with the date, for date triggers). */
  idFrom: z.array(z.string()).min(1),
});
export type AutomationTrigger = z.infer<typeof automationTrigger>;

export const automationAction = z.object({
  key: z.string(),
  label: z.string(),
  params: z.array(automationParam),
  /** What the action's result holds, for the next actions (`{last.text}`). */
  returns: z.array(automationField),
});
export type AutomationAction = z.infer<typeof automationAction>;

export const automationCatalog = z.object({ triggers: z.array(automationTrigger), actions: z.array(automationAction) });
export type AutomationCatalog = z.infer<typeof automationCatalog>;

const language = z.string().regex(/^[a-z]{2,3}$/);

/** The `automation` query: the module's triggers and actions in the caller's language (choices from the caller's org). */
export const automationQuery = { input: z.object({ language }), output: automationCatalog, vault: false as const, serverOnly: true as const };

export const automationDueInput = z.object({
  trigger: z.string(),
  /** Calendar dates (`YYYY-MM-DD`) whose records are due. */
  dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(400),
});
export type AutomationDueInput = z.infer<typeof automationDueInput>;
/** The `automationDue` query, for date triggers: one payload per record on those dates, in the caller's org, each with `orgId` and `date`. */
export const automationDueQuery = {
  input: automationDueInput,
  output: z.array(z.record(z.string(), z.unknown())),
  vault: false as const,
  serverOnly: true as const,
};

export const automateInput = z.object({
  action: z.string(),
  /** Placeholders already filled. */
  params: z.record(z.string(), z.unknown()),
  /** The event (and earlier actions' results as `steps` and `last`). */
  payload: z.record(z.string(), z.unknown()),
  language,
  ruleId: z.number(),
});
export type AutomateInput = z.infer<typeof automateInput>;
/** The `automate` command: runs one action as the org's automation account. */
export const automateCommand = {
  input: automateInput,
  output: z.object({ result: z.record(z.string(), z.unknown()).optional() }),
  vault: false as const,
  serverOnly: true as const,
};

// --- implementing a source ------------------------------------------------------------

/** A label in several languages; English is the fallback. */
export type Label = string | ({ en: string } & Record<string, string>);
export const say = (label: Label, lang: string): string => (typeof label === "string" ? label : (label[lang] ?? label.en));

type Choices<C> =
  readonly { value: string; label: Label }[] | ((call: C) => Promise<readonly { value: string; label: Label }[]> | readonly { value: string; label: Label }[]);

export interface ParamSpec<C> {
  key: string;
  label: Label;
  kind: ParamKind;
  required?: boolean;
  choices?: Choices<C>;
  /** The record type it holds: the editor searches the modules' `lookup` for it. */
  ref?: string;
  help?: Label;
}
export interface FieldSpec<C = unknown> {
  path: string;
  label: Label;
  kind?: ParamKind;
  /** The values it can hold, for picking a condition's value (`value` as the payload has it, in text: `"4"` for 4). */
  choices?: Choices<C>;
  /** The record type it holds (`projectId` holds a project's id). */
  ref?: string;
}
export interface TriggerSpec<C> {
  label: Label;
  /** Default "event": the contract's event of the same name. */
  kind?: "event" | "date";
  fields: readonly FieldSpec<C>[];
  idFrom: readonly string[];
  /** Date triggers: the payloads due on `dates`, as `call` (the org's automation account). */
  due?: (call: C, dates: readonly string[]) => Promise<readonly Record<string, unknown>[]> | readonly Record<string, unknown>[];
}
export interface ActionSpec<C> {
  label: Label;
  params: readonly ParamSpec<C>[];
  returns?: readonly FieldSpec<C>[];
  /** Runs as the org's automation account, with checked params. Throw to fail the run. */
  run: (
    call: C,
    params: Record<string, unknown>,
    context: { payload: Record<string, unknown>; language: string; ruleId: number },
  ) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
}

/** A param that didn't pass: rules records the message on the run. */
export class AutomationParamError extends Error {}

/** Checks and converts one param from what the rule holds (text from the editor, or a filled placeholder). */
export function coerceParam(spec: { key: string; kind: ParamKind; required?: boolean }, value: unknown, choices?: readonly string[]): unknown {
  const empty = value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
  if (empty) {
    if (spec.required) throw new AutomationParamError(`"${spec.key}" is required`);
    return undefined;
  }
  const bad = () => new AutomationParamError(`"${spec.key}" is not a valid ${spec.kind}: ${JSON.stringify(value).slice(0, 80)}`);
  const id = (v: unknown) => {
    const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
    if (!Number.isInteger(n) || n <= 0) throw bad();
    return n;
  };
  switch (spec.kind) {
    case "text":
    case "longText":
      return String(value);
    case "number": {
      const n = typeof value === "number" ? value : Number(String(value).trim());
      if (!Number.isFinite(n)) throw bad();
      return n;
    }
    case "boolean":
      if (value === true || value === "true") return true;
      if (value === false || value === "false") return false;
      throw bad();
    case "person":
      return id(value);
    case "people":
      return [
        ...new Set(
          // A list can hold people and whole lists from the event ({assigneeIds}), or be text "3, 4".
          (Array.isArray(value) ? value.flat() : String(value).split(","))
            .map((v) => (typeof v === "string" ? v.trim() : v))
            .filter((v) => v !== "")
            .map(id),
        ),
      ];
    case "choice":
      if (choices && !choices.includes(String(value))) throw bad();
      return String(value);
    case "ref":
      if (typeof value !== "string" || !/^[a-z][\w-]*:[^\s:]+$/i.test(value)) throw bad();
      return value;
    case "language":
      if (typeof value !== "string" || !/^[a-z]{2,3}$/.test(value)) throw bad();
      return value;
    case "date": {
      // A day, or the day of a timestamp filled in from the event.
      const day = String(value).trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) throw bad();
      return day;
    }
  }
}

type Schema = { _zod?: { def?: Record<string, unknown> } };
const defOf = (schema: unknown) => (schema as Schema)?._zod?.def;
/** Through optional, nullable and default wrappers to the schema inside. */
function unwrap(schema: unknown): unknown {
  let s = schema;
  for (let def = defOf(s); def && ["optional", "nullable", "default", "readonly", "catch", "nonoptional"].includes(String(def.type)); def = defOf(s))
    s = def.innerType;
  return s;
}
/** The schema at a dotted path in an object schema, or undefined when it isn't there. */
function schemaAt(schema: unknown, path: string): unknown {
  let s: unknown = schema;
  for (const key of path.split(".")) {
    const def = defOf(unwrap(s));
    // A record's values all share one schema (`attributes.contract`).
    if (def?.type === "record") {
      s = def.valueType;
      continue;
    }
    if (def?.type !== "object") return undefined;
    s = (def.shape as Record<string, unknown>)[key];
    if (s === undefined) return undefined;
  }
  return s;
}
const kindFrom = (schema: unknown): ParamKind | undefined => {
  const type = defOf(unwrap(schema))?.type;
  return type === "number" ? "number" : type === "boolean" ? "boolean" : undefined;
};

/**
 * Checks event triggers against the contract: each needs an event of its
 * name whose payload has every field and `idFrom` path. Throws when one
 * doesn't, so a module's tests catch a field that was renamed or never
 * there. Fields without a kind take it from the payload (numbers, flags).
 */
export function checkTriggers<C>(
  contract: { id: string; events?: object },
  triggers: Readonly<Record<string, TriggerSpec<C>>>,
): Record<string, TriggerSpec<C>> {
  const events = (contract.events ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(triggers).map(([key, t]) => {
      if ((t.kind ?? "event") !== "event") return [key, t];
      const declared = events[key];
      if (!declared) throw new Error(`${contract.id}: trigger "${key}" has no event of that name`);
      const payload = defOf(declared) ? declared : (declared as { payload?: unknown }).payload;
      for (const path of [...t.fields.map((f) => f.path), ...t.idFrom])
        if (schemaAt(payload, path) === undefined) throw new Error(`${contract.id}: "${path}" of trigger "${key}" isn't in the ${key} event's payload`);
      return [
        key,
        {
          ...t,
          fields: t.fields.map((f) => {
            const kind = f.kind ?? kindFrom(schemaAt(payload, f.path));
            return kind ? { ...f, kind } : f;
          }),
        },
      ];
    }),
  );
}

/**
 * One description of a module's triggers and actions, turned into the
 * handlers of its `automation` query, `automate` command and (with date
 * triggers) `automationDue` query. With `contract`, event triggers are
 * checked against its events (`checkTriggers`).
 */
export function defineAutomation<C>(spec: {
  contract?: { id: string; events?: object };
  triggers?: Readonly<Record<string, TriggerSpec<C>>>;
  actions?: Readonly<Record<string, ActionSpec<C>>>;
}) {
  const triggers = spec.contract && spec.triggers ? checkTriggers(spec.contract, spec.triggers) : (spec.triggers ?? {});
  const actions = spec.actions ?? {};
  const choicesOf = async (call: C, p: { choices?: Choices<C> }) => (typeof p.choices === "function" ? await p.choices(call) : p.choices);
  const field = (call: C, lang: string) => async (f: FieldSpec<C>) => {
    const choices = await choicesOf(call, f);
    return {
      path: f.path,
      label: say(f.label, lang),
      ...(f.kind ? { kind: f.kind } : {}),
      ...(f.ref ? { ref: f.ref } : {}),
      ...(choices ? { choices: choices.map((c) => ({ value: c.value, label: say(c.label, lang) })) } : {}),
    };
  };

  return {
    catalog: async (call: C, { language: lang }: { language: string }): Promise<AutomationCatalog> => ({
      triggers: await Promise.all(
        Object.entries(triggers).map(async ([key, t]) => ({
          key,
          label: say(t.label, lang),
          kind: t.kind ?? "event",
          fields: await Promise.all(t.fields.map(field(call, lang))),
          idFrom: [...t.idFrom],
        })),
      ),
      actions: await Promise.all(
        Object.entries(actions).map(async ([key, a]) => ({
          key,
          label: say(a.label, lang),
          params: await Promise.all(
            a.params.map(async (p) => {
              const choices = await choicesOf(call, p);
              return {
                key: p.key,
                label: say(p.label, lang),
                kind: p.kind,
                ...(p.required ? { required: true } : {}),
                ...(choices ? { choices: choices.map((c) => ({ value: c.value, label: say(c.label, lang) })) } : {}),
                ...(p.ref ? { ref: p.ref } : {}),
                ...(p.help ? { help: say(p.help, lang) } : {}),
              };
            }),
          ),
          returns: await Promise.all((a.returns ?? []).map(field(call, lang))),
        })),
      ),
    }),

    due: async (call: C, { trigger, dates }: AutomationDueInput): Promise<Record<string, unknown>[]> => {
      const t = triggers[trigger];
      if (!t || t.kind !== "date" || !t.due) throw new AutomationParamError(`no date trigger "${trigger}"`);
      return dates.length ? [...(await t.due(call, dates))] : [];
    },

    automate: async (call: C, input: AutomateInput): Promise<{ result?: Record<string, unknown> }> => {
      const a = actions[input.action];
      if (!a) throw new AutomationParamError(`no action "${input.action}"`);
      const params: Record<string, unknown> = {};
      for (const p of a.params) {
        const choices = p.kind === "choice" ? (await choicesOf(call, p))?.map((c) => c.value) : undefined;
        params[p.key] = coerceParam(p, input.params[p.key], choices);
      }
      const result = await a.run(call, params, { payload: input.payload, language: input.language, ruleId: input.ruleId });
      return result ? { result } : {};
    },
  };
}
