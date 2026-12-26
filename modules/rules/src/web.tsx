/**
 * The rules web part: the automation page. Each rule shows as a flow (when
 * → only if → then …) with its latest runs as a strip; the editor is the
 * same flow made editable, with fields that fit each param (a person
 * picker, a list, text with `{field}` placeholders); "Coming up" lists the
 * next runs of schedules and date rules. Install `rulesWeb` with the app's
 * web modules.
 */
import { formatDateTime } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { Link, ModuleRpcError, useCan, usePeople, webModule } from "@hakeee/module-host/web";
import type { AutomationField, AutomationParam } from "@hakeee/module-kit/automation";
import { Alert, AlertDescription, Badge, Button, Checkbox, Field, Input, StatusBadge, Textarea, type StatusTone } from "@hakeee/ui";
import { useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactElement, type ReactNode, type SubmitEvent } from "react";
import {
  rulesContract,
  type Catalog,
  type RecordRulesProps,
  type CatalogAction,
  type CatalogTrigger,
  type Condition,
  type Rule,
  type RuleAction,
  type Timing,
} from "./contract.js";
import { availablePaths, isAvailable, placeholdersIn, unknownPlaceholders } from "./placeholders.js";
import { rulesStrings } from "./strings.js";

export { rulesStrings } from "./strings.js";

const mod = webModule({ contract: rulesContract, strings: rulesStrings });
type T = ReturnType<typeof mod.useT>;
type Op = Condition["op"];
type RunStatus = Rule["recent"][number];
const OPS: readonly Op[] = ["eq", "neq", "in", "contains", "startsWith", "gt", "lt", "exists"];
const TEXT_OPS: readonly Op[] = ["eq", "neq", "in", "contains", "startsWith", "exists"];
const PICKED_OPS: readonly Op[] = ["eq", "neq", "in", "exists"];
const OPS_BY_KIND: Partial<Record<NonNullable<AutomationField["kind"]>, readonly Op[]>> = {
  number: ["eq", "neq", "gt", "lt", "in", "exists"],
  date: ["eq", "gt", "lt", "exists"],
  boolean: ["eq", "neq", "exists"],
  person: PICKED_OPS,
  choice: PICKED_OPS,
  // "starts with client:" picks a kind of record.
  ref: ["eq", "neq", "in", "startsWith", "exists"],
  people: ["contains", "exists"],
};
/** The comparisons that fit a field: after and before for days, more and less for numbers; every one for a path typed by hand. */
export function opsFor(field: AutomationField | undefined): readonly Op[] {
  if (!field) return OPS;
  return (field.kind && OPS_BY_KIND[field.kind]) ?? (field.choices?.length || field.ref ? PICKED_OPS : TEXT_OPS);
}
/** A comparison in words, for the field it's on: "is after" for days, "is more than" for numbers. */
const opLabel = (t: T, op: Op, field: AutomationField | undefined) =>
  field?.kind === "date" && (op === "gt" || op === "lt") ? t(op === "gt" ? "op.after" : "op.before") : t(`op.${op}`);
const RUN_TONES: Record<RunStatus, StatusTone> = { ok: "ok", failed: "error", skipped: "idle" };
const RUN_COLOURS: Record<RunStatus, string> = { ok: "bg-emerald-500", failed: "bg-destructive", skipped: "bg-muted-foreground/30" };
const selectClass = "h-9 rounded-md border border-input bg-background px-2 text-sm";
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Sources whose names the page knows; any other shows its id. */
const KNOWN_SOURCES = ["rules", "app", "tasks", "files", "notes", "messaging", "snippets", "orgs", "push", "ai", "calendar"] as const;

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError) {
    if (error.status === 400) return t("error.invalid");
    if (error.status === 403) return t("error.forbidden");
    if (error.status === 404) return t("error.notFound");
  }
  return t("error.other");
}

function Problem({ children }: { children: ReactNode }) {
  return children ? (
    <Alert variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  ) : null;
}

const sourceName = (t: T, source: string) =>
  (KNOWN_SOURCES as readonly string[]).includes(source) ? t(`source.${source as (typeof KNOWN_SOURCES)[number]}`) : source;

/** What a person typed, as the value a condition compares: numbers and booleans as such, lists for "is one of". */
export function parseValue(op: Op, text: string): Condition["value"] {
  if (op === "exists") return undefined;
  if (op === "contains" || op === "startsWith") return text.trim();
  const number = (s: string) => (/^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s);
  if (op === "in")
    return text
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map(number);
  const v = text.trim();
  return v === "true" ? true : v === "false" ? false : number(v);
}

/** A condition's value as text in the editor. */
const valueText = (value: Condition["value"]) => (Array.isArray(value) ? value.join(", ") : value === undefined ? "" : String(value));

type Option = { value: string; label: string };
/** The values a field can hold, to pick from: its own list, people, yes/no; null when it's free text. */
function optionsFor(
  field: AutomationField | undefined,
  people: readonly { id: number; name: string }[] | null | undefined,
  yesNo: readonly [string, string],
): Option[] | null {
  if (field?.choices?.length) return field.choices;
  if ((field?.kind === "person" || field?.kind === "people") && people?.length) return people.map((p) => ({ value: String(p.id), label: p.name }));
  if (field?.kind === "boolean")
    return [
      { value: "true", label: yesNo[0] },
      { value: "false", label: yesNo[1] },
    ];
  return null;
}

/** A condition's value in words: a project's name instead of its id, a person's name. */
function conditionValueText(value: Condition["value"], options: Option[] | null, field?: AutomationField, labels?: Map<string, string>): string {
  const record = (v: string | number | boolean) =>
    field?.ref || field?.kind === "ref" ? labels?.get(refOf(field.ref, field.kind !== "ref", v) ?? "") : undefined;
  const one = (v: string | number | boolean) => record(v) ?? options?.find((o) => o.value === String(v))?.label ?? String(v);
  return Array.isArray(value) ? value.map(one).join(", ") : value === undefined ? "" : one(value);
}

/** When a schedule or date rule runs, in words. */
export function timingText(t: T, kind: CatalogTrigger["kind"] | undefined, timing: Timing): string | null {
  const time = timing.time ?? "08:00";
  if (kind === "schedule") {
    if (timing.every === "day") return t("summary.day", { time });
    if (timing.every === "week") return t("summary.week", { days: (timing.days ?? []).map((d) => t(`weekday.${d as 0}`)).join(", "), time });
    if (timing.every === "month") return t("summary.month", { days: (timing.days ?? []).join(", "), time });
    return null;
  }
  if (kind === "date") {
    const offset = timing.offsetDays ?? 0;
    return offset === 0 ? t("summary.on", { time }) : offset < 0 ? t.plural("summary.before", -offset, { time }) : t.plural("summary.after", offset, { time });
  }
  return null;
}

// --- the flow ---------------------------------------------------------------------------

const STEP_STYLES = { when: "border-l-sky-500", if: "border-l-violet-500", then: "border-l-emerald-500" } as const;

function Step({ kind, label, title, children }: { kind: keyof typeof STEP_STYLES; label: string; title: ReactNode; children?: ReactNode }) {
  return (
    <li className={`min-w-0 flex-1 basis-40 rounded-md border border-l-4 bg-card p-2.5 ${STEP_STYLES[kind]}`} data-step={kind}>
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="text-sm font-medium">{title}</div>
      {children && <div className="mt-0.5 text-xs text-muted-foreground">{children}</div>}
    </li>
  );
}

/** Param values as short text for the flow: people by name, choices by label. */
function paramSummary(
  t: T,
  action: CatalogAction | undefined,
  params: RuleAction["params"],
  names: Map<number, string>,
  labels: Map<string, string> = new Map(),
): string {
  const shown = (p: AutomationParam | undefined, v: unknown): string => {
    if (Array.isArray(v)) return v.map((x) => shown(p, x)).join(", ");
    if (p?.ref || p?.kind === "ref") {
      const r = refOf(p.ref, p.kind !== "ref", v);
      if (r && labels.has(r)) return labels.get(r)!;
    }
    if (p?.kind === "person" || p?.kind === "people") {
      const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
      if (!Number.isNaN(n)) return names.get(n) ?? `#${n}`;
    }
    if (p?.kind === "choice") return p.choices?.find((c) => c.value === String(v))?.label ?? String(v);
    if (p?.kind === "boolean") return v === true || v === "true" ? t("yes") : t("no");
    return String(v);
  };
  return Object.entries(params)
    .filter(([, v]) => v !== "" && v !== undefined && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => {
      const p = action?.params.find((x) => x.key === k);
      const text = shown(p, v);
      return `${p?.label ?? k}: ${text.length > 60 ? `${text.slice(0, 57)}…` : text}`;
    })
    .join(" · ");
}

/** A rule as a row of cards: when → only if → then 1 → then 2. */
export function RuleFlow({ rule, catalog }: { rule: Pick<Rule, "trigger" | "timing" | "conditions" | "actions">; catalog: Catalog | undefined }) {
  const t = mod.useT();
  const people = usePeople();
  const names = new Map((people ?? []).map((p) => [p.id, p.name]));
  const trigger = catalog?.triggers.find((x) => x.key === rule.trigger);
  const fieldOf = (path: string) => trigger?.fields.find((f) => f.path === path);
  const label = (path: string) => fieldOf(path)?.label ?? path;
  const actions = rule.actions.map((a) => catalog?.actions.find((x) => x.key === a.type));
  // Records the rule names, to show by name.
  const refs = [
    ...rule.conditions.flatMap((c) => {
      const f = fieldOf(c.path);
      return f?.ref || f?.kind === "ref" ? [c.value].flat().map((v) => refOf(f.ref, f.kind !== "ref", v)) : [];
    }),
    ...rule.actions.flatMap((a, i) =>
      Object.entries(a.params).flatMap(([k, v]) => {
        const p = actions[i]?.params.find((x) => x.key === k);
        return p?.ref || p?.kind === "ref" ? [v].flat().map((x) => refOf(p.ref, p.kind !== "ref", x)) : [];
      }),
    ),
  ].filter((r): r is string => !!r);
  const labels = useRecordLabels(refs);
  const shown = (c: Condition) => conditionValueText(c.value, optionsFor(fieldOf(c.path), people, [t("yes"), t("no")]), fieldOf(c.path), labels);
  return (
    <ol className="flex flex-wrap gap-2" aria-label={t("flow")}>
      <Step kind="when" label={t("when")} title={trigger?.label ?? rule.trigger}>
        {[trigger && sourceName(t, trigger.source), timingText(t, trigger?.kind, rule.timing)].filter(Boolean).join(" · ")}
      </Step>
      {rule.conditions.length > 0 && (
        <Step
          kind="if"
          label={t("if")}
          title={rule.conditions.map((c) => `${label(c.path)} ${opLabel(t, c.op, fieldOf(c.path))}${c.op === "exists" ? "" : ` ${shown(c)}`}`).join(", ")}
        />
      )}
      {rule.actions.map((a, i) => {
        const action = actions[i];
        return (
          <Step key={i} kind="then" label={rule.actions.length > 1 ? t("thenN", { n: i + 1 }) : t("then")} title={action?.label ?? a.type}>
            {paramSummary(t, action, a.params, names, labels)}
          </Step>
        );
      })}
    </ol>
  );
}

/** The latest runs as small squares, oldest first. */
function RunStrip({ recent }: { recent: readonly RunStatus[] }) {
  const t = mod.useT();
  if (recent.length === 0) return null;
  const count = (s: RunStatus) => recent.filter((r) => r === s).length;
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="flex gap-0.5" role="img" aria-label={t("recent", { ok: count("ok"), failed: count("failed"), skipped: count("skipped") })}>
        {[...recent].reverse().map((s, i) => (
          <span key={i} className={`size-2.5 rounded-sm ${RUN_COLOURS[s]}`} data-run={s} />
        ))}
      </span>
      {t("recent", { ok: count("ok"), failed: count("failed"), skipped: count("skipped") })}
    </div>
  );
}

// --- page -----------------------------------------------------------------------------

function RulesPage() {
  const t = mod.useT();
  const language = useLanguage();
  const rules = mod.useModule(rulesContract);
  const list = rules.queries.list.useQuery({});
  const catalog = rules.queries.catalog.useQuery({ language });
  const manage = useCan("rules:manage");
  const mayEdit = useCan("rules:save") && manage;
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "map">("list");

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      return true;
    } catch (error) {
      setProblem(problemText(t, error));
      return false;
    } finally {
      await rules.invalidateAll();
    }
  };
  const save = (id: number | undefined) => (input: RuleInput) =>
    run(() => rules.commands.save.call({ ...(id === undefined ? {} : { id }), ...input })).then((ok) => ok && setEditing(null));

  return (
    <main className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        {mayEdit && editing === null && view === "list" && <Button onClick={() => setEditing("new")}>{t("new")}</Button>}
        <div className="ml-auto flex gap-1" role="group" aria-label={t("view")}>
          {(["list", "map"] as const).map((v) => (
            <Button key={v} size="sm" variant={view === v ? "secondary" : "ghost"} aria-pressed={view === v} onClick={() => setView(v)}>
              {v === "list" ? t("viewList") : t("viewMap")}
            </Button>
          ))}
        </div>
      </div>
      <Problem>{problem}</Problem>
      {editing === "new" && catalog.data && <RuleEditor catalog={catalog.data} onSave={save(undefined)} onCancel={() => setEditing(null)} />}
      {list.isPending || catalog.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : list.isError ? (
        <Problem>{problemText(t, list.error)}</Problem>
      ) : list.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : view === "map" ? (
        <RulesMap rules={list.data} catalog={catalog.data ?? { triggers: [], actions: [] }} />
      ) : (
        <>
          <ul className="divide-y rounded-lg border">
            {list.data.map((rule) =>
              editing !== "new" && editing?.id === rule.id && catalog.data ? (
                <li key={rule.id} className="p-4" data-rule={rule.id}>
                  <RuleEditor rule={rule} catalog={catalog.data} onSave={save(rule.id)} onCancel={() => setEditing(null)} />
                </li>
              ) : (
                <RuleItem key={rule.id} rule={rule} catalog={catalog.data} mayEdit={mayEdit} run={run} onEdit={() => setEditing(rule)} />
              ),
            )}
          </ul>
          <ComingUp rules={list.data} />
        </>
      )}
    </main>
  );
}

/**
 * What's wrong with a saved rule now: its event or an action isn't offered
 * any more (a module was removed), or a step uses a value that won't be
 * there (rules saved before that was checked, or a field that went away).
 */
export function ruleProblems(
  rule: Pick<Rule, "trigger" | "actions">,
  catalog: Catalog,
): { key: "problem.trigger" | "problem.action" | "problem.value"; vars: Record<string, string | number> }[] {
  const out: ReturnType<typeof ruleProblems> = [];
  if (!catalog.triggers.some((x) => x.key === rule.trigger)) return [{ key: "problem.trigger", vars: { trigger: rule.trigger } }];
  rule.actions.forEach((a, i) => {
    if (!catalog.actions.some((x) => x.key === a.type)) out.push({ key: "problem.action", vars: { n: i + 1, action: a.type } });
  });
  for (const u of unknownPlaceholders(catalog, rule.trigger, rule.actions))
    out.push({ key: "problem.value", vars: { n: u.action + 1, value: `{${u.placeholder}}` } });
  return out;
}

function RuleProblems({ rule, catalog }: { rule: Rule; catalog: Catalog | undefined }) {
  const t = mod.useT();
  const problems = catalog ? ruleProblems(rule, catalog) : [];
  if (!problems.length) return null;
  return (
    <ul className="space-y-0.5 text-xs text-destructive" aria-label={t("problems")} data-problems>
      {problems.map((p, i) => (
        <li key={i}>{t(p.key, p.vars)}</li>
      ))}
    </ul>
  );
}

// --- the map ---------------------------------------------------------------------------

type Picked = { kind: "trigger" | "rule" | "action"; key: string } | null;

/** Which events, rules and actions belong with the one picked: an event's rules and what they do, a rule's event and actions, an action's rules and their events. */
export function connected(rules: readonly Pick<Rule, "id" | "trigger" | "actions">[], picked: Picked) {
  const lit = { triggers: new Set<string>(), rules: new Set<number>(), actions: new Set<string>() };
  if (!picked) return null;
  const chosen = rules.filter((r) =>
    picked.kind === "rule" ? String(r.id) === picked.key : picked.kind === "trigger" ? r.trigger === picked.key : r.actions.some((a) => a.type === picked.key),
  );
  for (const r of chosen) {
    lit.rules.add(r.id);
    lit.triggers.add(r.trigger);
    for (const a of r.actions) lit.actions.add(a.type);
  }
  return lit;
}

/** One column of the map: items grouped by the module they come from. */
function MapColumn<I extends { key: string; source?: string }>({
  title,
  step,
  items,
  label,
  count,
  lit,
  picked,
  onPick,
}: {
  title: string;
  step: keyof typeof STEP_STYLES;
  items: readonly I[];
  label: (item: I) => ReactNode;
  count?: (item: I) => number;
  lit: (item: I) => boolean | null;
  picked: (item: I) => boolean;
  onPick: (item: I) => void;
}) {
  const t = mod.useT();
  const groups = new Map<string, I[]>();
  for (const item of items) groups.set(item.source ?? "", [...(groups.get(item.source ?? "") ?? []), item]);
  return (
    <section className="min-w-0 flex-1 basis-56 space-y-2" aria-label={title}>
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h2>
      {[...groups].map(([source, group]) => (
        <div key={source} className="space-y-1">
          {source && <div className="text-xs text-muted-foreground">{sourceName(t, source)}</div>}
          {group.map((item) => {
            const on = lit(item);
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={picked(item)}
                data-map={step}
                data-key={item.key}
                data-lit={on === null ? undefined : String(on)}
                onClick={() => onPick(item)}
                className={`flex w-full items-center gap-2 rounded-md border border-l-4 bg-card px-2.5 py-1.5 text-left text-sm transition-opacity ${STEP_STYLES[step]} ${
                  on === false ? "opacity-30" : ""
                } ${picked(item) ? "ring-2 ring-ring" : ""}`}
              >
                <span className="min-w-0 flex-1">{label(item)}</span>
                {count && <span className="shrink-0 text-xs text-muted-foreground">{t.plural("usedBy", count(item))}</span>}
              </button>
            );
          })}
        </div>
      ))}
    </section>
  );
}

/**
 * The org's rules at a glance, in three columns: the events that start
 * them, the rules, and the actions they take, each grouped by module.
 * Picking one lights up what it's connected to.
 */
export function RulesMap({ rules, catalog }: { rules: readonly Rule[]; catalog: Catalog }) {
  const t = mod.useT();
  const [picked, setPicked] = useState<Picked>(null);
  const lit = connected(rules, picked);
  const pick = (kind: NonNullable<Picked>["kind"], key: string) => setPicked(picked?.kind === kind && picked.key === key ? null : { kind, key });
  const usedTriggers = new Set(rules.map((r) => r.trigger));
  const usedActions = new Set(rules.flatMap((r) => r.actions.map((a) => a.type)));
  const known = <X extends { key: string }>(list: readonly X[], used: Set<string>, unknown: (key: string) => X) => [
    ...list.filter((x) => used.has(x.key)),
    ...[...used].filter((k) => !list.some((x) => x.key === k)).map(unknown),
  ];
  const triggers = known(catalog.triggers, usedTriggers, (key) => ({ key, label: key, source: "" }) as CatalogTrigger);
  const actions = known(catalog.actions, usedActions, (key) => ({ key, label: key, source: "" }) as CatalogAction);
  const ruleItems = rules.map((r) => ({ key: String(r.id), rule: r }));

  return (
    <div className="space-y-3" role="region" aria-label={t("map")}>
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <span>{t("mapHint")}</span>
        {picked && (
          <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>
            {t("clearSelection")}
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-6">
        <MapColumn
          title={t("when")}
          step="when"
          items={triggers}
          label={(x) => x.label}
          count={(x) => rules.filter((r) => r.trigger === x.key).length}
          lit={(x) => (lit ? lit.triggers.has(x.key) : null)}
          picked={(x) => picked?.kind === "trigger" && picked.key === x.key}
          onPick={(x) => pick("trigger", x.key)}
        />
        <MapColumn
          title={t("mapRules")}
          step="if"
          items={ruleItems}
          label={({ rule }) => (
            <span className={rule.enabled ? "" : "text-muted-foreground line-through"}>
              {rule.name}
              {timingText(t, catalog.triggers.find((x) => x.key === rule.trigger)?.kind, rule.timing) && (
                <span className="block text-xs font-normal text-muted-foreground no-underline">
                  {timingText(t, catalog.triggers.find((x) => x.key === rule.trigger)?.kind, rule.timing)}
                </span>
              )}
            </span>
          )}
          lit={(x) => (lit ? lit.rules.has(x.rule.id) : null)}
          picked={(x) => picked?.kind === "rule" && picked.key === x.key}
          onPick={(x) => pick("rule", x.key)}
        />
        <MapColumn
          title={t("then")}
          step="then"
          items={actions}
          label={(x) => x.label}
          count={(x) => rules.filter((r) => r.actions.some((a) => a.type === x.key)).length}
          lit={(x) => (lit ? lit.actions.has(x.key) : null)}
          picked={(x) => picked?.kind === "action" && picked.key === x.key}
          onPick={(x) => pick("action", x.key)}
        />
      </div>
    </div>
  );
}

// --- on a record ------------------------------------------------------------------------

/**
 * The rules about one record (`project:4`), as flows with their latest runs,
 * for a record's page: those naming it, then those acting on every record of
 * its kind.
 */
function RecordRules({ record, title }: RecordRulesProps) {
  const t = mod.useT();
  const language = useLanguage();
  const rules = mod.useModule(rulesContract);
  const about = rules.queries.about.useQuery({ ref: record });
  const catalog = rules.queries.catalog.useQuery({ language });
  const list = (items: readonly Rule[], group: "record" | "kind") => (
    <ul className="space-y-3" data-rules={group}>
      {items.map((rule) => (
        <li key={rule.id} className="space-y-1.5 text-sm" data-rule={rule.id}>
          <div className="flex items-center gap-2">
            <span className="font-medium">{rule.name}</span>
            {!rule.enabled && <Badge variant="outline">{t("off")}</Badge>}
          </div>
          <div className={rule.enabled ? "" : "opacity-60"}>
            <RuleFlow rule={rule} catalog={catalog.data} />
          </div>
          <RunStrip recent={rule.recent} />
        </li>
      ))}
    </ul>
  );
  const named = about.data?.filter((r) => r.match === "record") ?? [];
  const kind = about.data?.filter((r) => r.match === "kind") ?? [];
  return (
    <section className="space-y-2" aria-label={title ?? t("aboutTitle")}>
      {title && <h2 className="text-lg font-semibold">{title}</h2>}
      {about.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : about.isError ? (
        <Problem>{problemText(t, about.error)}</Problem>
      ) : about.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("aboutEmpty")}</p>
      ) : (
        <>
          {named.length > 0 && list(named, "record")}
          {kind.length > 0 && (
            <>
              <h3 className="pt-1 text-sm font-medium text-muted-foreground">{t("aboutKind")}</h3>
              {list(kind, "kind")}
            </>
          )}
        </>
      )}
      <Link to={rulesContract.pages.rules} params={{}} className="text-sm text-muted-foreground hover:underline">
        {t("aboutAll")}
      </Link>
    </section>
  );
}

/** The next runs of schedules and date rules. */
function ComingUp({ rules: all }: { rules: readonly Rule[] }) {
  const t = mod.useT();
  const language = useLanguage();
  const rules = mod.useModule(rulesContract);
  const upcoming = rules.queries.upcoming.useQuery({ days: 7 });
  const names = new Map(all.map((r) => [r.id, r.name]));
  return (
    <section className="space-y-2" aria-label={t("upcoming")}>
      <h2 className="text-lg font-semibold">{t("upcoming")}</h2>
      {upcoming.isPending ? null : upcoming.isError ? (
        <Problem>{problemText(t, upcoming.error)}</Problem>
      ) : upcoming.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("upcomingEmpty")}</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {upcoming.data.map((u, i) => (
            <li key={i} className="flex flex-wrap gap-x-3">
              <span className="w-40 text-muted-foreground">{formatDateTime(u.at, language, timeZone())}</span>
              <span className="font-medium">{names.get(u.ruleId) ?? `#${u.ruleId}`}</span>
              {u.count !== undefined && <span className="text-muted-foreground">{t.plural("upcomingCount", u.count)}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RuleItem({
  rule,
  catalog,
  mayEdit,
  run,
  onEdit,
}: {
  rule: Rule;
  catalog: Catalog | undefined;
  mayEdit: boolean;
  run: (action: () => Promise<unknown>) => Promise<boolean>;
  onEdit: () => void;
}) {
  const t = mod.useT();
  const rules = mod.useModule(rulesContract);
  const [confirming, setConfirming] = useState(false);
  const [showRuns, setShowRuns] = useState(false);
  return (
    <li className="space-y-2 p-4 text-sm" data-rule={rule.id}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Checkbox
          aria-label={t("enabled", { name: rule.name })}
          checked={rule.enabled}
          disabled={!mayEdit}
          onCheckedChange={(v) => void run(() => rules.commands.setEnabled.call({ id: rule.id, enabled: v === true }))}
        />
        <span className="font-medium">{rule.name}</span>
        <Badge variant={rule.enabled ? "secondary" : "outline"}>{rule.enabled ? t("on") : t("off")}</Badge>
        {rule.failures > 0 && (
          <span className="text-destructive">{rule.enabled ? t.plural("failing", rule.failures) : t.plural("switchedOff", rule.failures)}</span>
        )}
        <span className="ml-auto flex items-center gap-1">
          {confirming ? (
            <>
              <span>{t("confirmRemove", { name: rule.name })}</span>
              <Button size="sm" variant="destructive" onClick={() => void run(() => rules.commands.remove.call({ id: rule.id }))}>
                {t("confirmYes")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                {t("cancel")}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="ghost" aria-expanded={showRuns} onClick={() => setShowRuns(!showRuns)}>
                {showRuns ? t("hideRuns") : t("runs")}
              </Button>
              {mayEdit && (
                <>
                  <Button size="sm" variant="ghost" onClick={onEdit}>
                    {t("edit")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
                    {t("remove")}
                  </Button>
                </>
              )}
            </>
          )}
        </span>
      </div>
      <div className={rule.enabled ? "" : "opacity-60"}>
        <RuleFlow rule={rule} catalog={catalog} />
      </div>
      <RuleProblems rule={rule} catalog={catalog} />
      <RunStrip recent={rule.recent} />
      {showRuns && <Runs ruleId={rule.id} />}
    </li>
  );
}

function Runs({ ruleId }: { ruleId: number }) {
  const t = mod.useT();
  const language = useLanguage();
  const rules = mod.useModule(rulesContract);
  const runs = rules.queries.runs.useQuery({ ruleId, limit: 50 });
  if (runs.isPending) return <p className="text-muted-foreground">{t("loading")}</p>;
  if (runs.isError) return <Problem>{problemText(t, runs.error)}</Problem>;
  if (runs.data.length === 0) return <p className="text-muted-foreground">{t("noRuns")}</p>;
  return (
    <ul className="space-y-1 rounded-md bg-muted p-3" aria-label={t("runs")}>
      {runs.data.map((r) => (
        <li key={r.id} className="flex flex-wrap gap-x-3">
          <StatusBadge tone={RUN_TONES[r.status]}>{t(`run.${r.status}`)}</StatusBadge>
          <span className="text-muted-foreground">{formatDateTime(r.createdAt, language, timeZone())}</span>
          {r.error && <span className="text-destructive">{r.error}</span>}
        </li>
      ))}
    </ul>
  );
}

// --- editor ---------------------------------------------------------------------------

interface RuleInput {
  name: string;
  trigger: string;
  timing?: Timing;
  conditions: Condition[];
  actions: RuleAction[];
}
type ConditionDraft = { path: string; op: Op; value: string };
type ActionDraft = { type: string; params: Record<string, unknown> };

/** A select with its options grouped by where they come from. */
function SourceSelect({
  label,
  placeholder,
  items,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  items: readonly { key: string; label: string; source: string }[];
  value: string;
  onChange: (key: string) => void;
}) {
  const t = mod.useT();
  const sources = [...new Set(items.map((x) => x.source))];
  return (
    <select aria-label={label} className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {sources.map((s) => (
        <optgroup key={s} label={sourceName(t, s)}>
          {items
            .filter((x) => x.source === s)
            .map((x) => (
              <option key={x.key} value={x.key}>
                {x.label}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}

function TimingEditor({ kind, timing, onChange }: { kind: "schedule" | "date"; timing: Timing; onChange: (timing: Timing) => void }) {
  const t = mod.useT();
  const time = (
    <Field label={t("timing.time")}>
      <Input type="time" className="h-9 w-32" value={timing.time ?? "08:00"} onChange={(e) => onChange({ ...timing, time: e.target.value })} />
    </Field>
  );
  if (kind === "date")
    return (
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t("timing.offset")}>
          <Input
            type="number"
            className="h-9 w-24"
            min={-365}
            max={365}
            value={timing.offsetDays ?? 0}
            onChange={(e) => onChange({ ...timing, offsetDays: Number(e.target.value) || 0 })}
          />
        </Field>
        {time}
        <p className="basis-full text-xs text-muted-foreground">{t("hint.offset")}</p>
      </div>
    );
  const every = timing.every ?? "week";
  const days = timing.days ?? [];
  const toggle = (d: number) => onChange({ ...timing, every, days: days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort((a, b) => a - b) });
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t("timing.every")}>
          <select className={selectClass} value={every} onChange={(e) => onChange({ ...timing, every: e.target.value as Timing["every"], days: [] })}>
            {(["day", "week", "month"] as const).map((x) => (
              <option key={x} value={x}>
                {t(`every.${x}`)}
              </option>
            ))}
          </select>
        </Field>
        {time}
      </div>
      {every === "week" && (
        <div className="flex flex-wrap gap-3" role="group" aria-label={t("timing.days")}>
          {[0, 1, 2, 3, 4, 5, 6].map((d) => (
            <label key={d} className="flex items-center gap-1 text-sm">
              <Checkbox checked={days.includes(d)} onCheckedChange={() => toggle(d)} />
              {t(`weekday.${d as 0}`)}
            </label>
          ))}
        </div>
      )}
      {every === "month" && (
        <Field label={t("timing.monthDays")}>
          <Input
            className="h-9 w-48"
            value={days.join(", ")}
            placeholder="1, 15"
            onChange={(e) =>
              onChange({
                ...timing,
                every,
                days: [
                  ...new Set(
                    e.target.value
                      .split(",")
                      .map((s) => Number(s.trim()))
                      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 31),
                  ),
                ],
              })
            }
          />
        </Field>
      )}
    </div>
  );
}

/** A value from the event or an earlier action, offered where a param of that kind is wanted. */
type Source = { value: string; label: string; kind?: AutomationField["kind"]; ref?: string };

const REF = /^[a-z][\w-]*:[^\s:]+$/i;
/** The ref a picked value stands for: the value itself, or `type:id` for a bare id; none for placeholders. */
function refOf(type: string | undefined, asId: boolean, v: unknown): string | null {
  const s = String(v).trim();
  if (!s || s.startsWith("{")) return null;
  if (!asId) return REF.test(s) ? s : null;
  return type && /^[^\s:,]+$/.test(s) ? `${type}:${s}` : null;
}

/** Names of records (`project:4` → "Spring course"), from the modules' lookups as the caller. */
function useRecordLabels(refs: readonly string[]): Map<string, string> {
  const language = useLanguage();
  const rules = mod.useModule(rulesContract);
  const unique = [...new Set(refs)].sort().slice(0, 100);
  const q = rules.queries.lookup.useQuery({ refs: unique, language }, { enabled: unique.length > 0 });
  return new Map((q.data ?? []).map((i) => [i.ref, i.label]));
}

/**
 * Records picked by searching the modules' lookups: one, or several with
 * `multiple` (kept as "4, 7"). With `asId` the value is the bare id ("4"),
 * else the ref ("project:4"). Values from the event or earlier actions
 * (`sources`) are offered beside the results, and typed text can be used
 * as it is.
 */
export function RecordPicker({
  type,
  label,
  value,
  onChange,
  asId = false,
  multiple = false,
  sources = [],
}: {
  type?: string | undefined;
  label: string;
  value: string;
  onChange: (v: string) => void;
  asId?: boolean;
  multiple?: boolean;
  sources?: readonly Source[];
}) {
  const t = mod.useT();
  const language = useLanguage();
  const rules = mod.useModule(rulesContract);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const chosen = multiple
    ? value
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean)
    : value.trim()
      ? [value.trim()]
      : [];
  const labels = useRecordLabels(chosen.map((v) => refOf(type, asId, v)).filter((r): r is string => !!r));
  const results = rules.queries.lookup.useQuery({ ...(type ? { type } : {}), query, language, limit: 8 }, { enabled: open });
  const display = (v: string) => sources.find((s) => s.value === v)?.label ?? labels.get(refOf(type, asId, v) ?? "") ?? v;
  const pick = (v: string) => {
    onChange(multiple ? [...chosen.filter((x) => x !== v), v].join(", ") : v);
    setQuery("");
    if (!multiple) setOpen(false);
  };
  const fitting = sources.filter((s) => !query || s.label.toLowerCase().includes(query.toLowerCase()));
  const found = (results.data ?? []).filter((r) => !type || r.ref.startsWith(`${type}:`));
  return (
    <fieldset className="space-y-1" data-picker={type ?? "any"}>
      <legend className="text-sm font-medium">{label}</legend>
      {chosen.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {chosen.map((v) => (
            <Badge key={v} variant="secondary" className="gap-1" data-picked={v}>
              {display(v)}
              <button type="button" aria-label={t("unpick", { name: display(v) })} onClick={() => onChange(chosen.filter((x) => x !== v).join(", "))}>
                ×
              </button>
            </Badge>
          ))}
        </div>
      )}
      <Input
        aria-label={t("search", { label })}
        value={query}
        className="h-9"
        placeholder={t("searchHint")}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
          if (e.key === "Enter") {
            e.preventDefault();
            const first = fitting[0]?.value ?? (found[0] && (asId ? found[0].ref.slice(found[0].ref.indexOf(":") + 1) : found[0].ref)) ?? query.trim();
            if (first) pick(first);
          }
        }}
      />
      {open && (
        <ul className="max-h-60 overflow-auto rounded-md border bg-popover p-1 text-sm shadow-sm" role="listbox" aria-label={label}>
          {fitting.map((s) => (
            <li key={s.value}>
              <button
                type="button"
                role="option"
                aria-selected={chosen.includes(s.value)}
                className="w-full rounded px-2 py-1 text-left hover:bg-accent"
                onClick={() => pick(s.value)}
              >
                {s.label}
              </button>
            </li>
          ))}
          {found.map((r) => (
            <li key={r.ref}>
              <button
                type="button"
                role="option"
                aria-selected={chosen.includes(asId ? r.ref.slice(r.ref.indexOf(":") + 1) : r.ref)}
                className="w-full rounded px-2 py-1 text-left hover:bg-accent"
                onClick={() => pick(asId ? r.ref.slice(r.ref.indexOf(":") + 1) : r.ref)}
              >
                {r.label}
                <span className="ml-2 text-xs text-muted-foreground">
                  {r.typeLabel}
                  {r.hint ? ` · ${r.hint}` : ""}
                </span>
              </button>
            </li>
          ))}
          {query.trim() && (
            <li>
              <button
                type="button"
                role="option"
                aria-selected={false}
                className="w-full rounded px-2 py-1 text-left text-muted-foreground hover:bg-accent"
                onClick={() => pick(query.trim())}
              >
                {t("useTyped", { text: query.trim() })}
              </button>
            </li>
          )}
          {!query.trim() && fitting.length === 0 && found.length === 0 && !results.isPending && (
            <li className="px-2 py-1 text-muted-foreground">{t("noMatches")}</li>
          )}
        </ul>
      )}
    </fieldset>
  );
}

/**
 * A condition's value, picked to fit the field: one of its values from a
 * list (several for "is one of"), a person, yes/no; text otherwise. Kept as
 * text ("4", "a, b"), which `parseValue` reads.
 */
function ConditionValue({ field, op, value, onChange }: { field: AutomationField | undefined; op: Op; value: string; onChange: (v: string) => void }) {
  const t = mod.useT();
  const people = usePeople();
  const options = optionsFor(field, people, [t("yes"), t("no")]);
  if ((field?.ref || field?.kind === "ref") && (op === "eq" || op === "neq" || op === "in"))
    return <RecordPicker type={field.ref} label={t("value")} value={value} onChange={onChange} asId={field.kind !== "ref"} multiple={op === "in"} />;
  const text = () => <Input aria-label={t("value")} value={value} className="h-9 w-48" onChange={(e) => onChange(e.target.value)} />;
  if (op === "exists") return null;
  if (field?.kind === "date" && op !== "in")
    return <Input type="date" aria-label={t("value")} value={value} className="h-9 w-44" onChange={(e) => onChange(e.target.value)} />;
  if (field?.kind === "number" && op !== "in")
    return <Input type="number" step="any" aria-label={t("value")} value={value} className="h-9 w-32" onChange={(e) => onChange(e.target.value)} />;
  if (!options || op === "startsWith" || (op === "contains" && field?.kind !== "people")) return text();
  if (op === "in") {
    const chosen = value
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
    const toggle = (v: string) => onChange((chosen.includes(v) ? chosen.filter((x) => x !== v) : [...chosen, v]).join(", "));
    return (
      <span className="flex flex-wrap gap-x-3 gap-y-1" role="group" aria-label={t("value")}>
        {options.map((o) => (
          <label key={o.value} className="flex items-center gap-1 text-sm">
            <Checkbox checked={chosen.includes(o.value)} onCheckedChange={() => toggle(o.value)} />
            {o.label}
          </label>
        ))}
      </span>
    );
  }
  const known = value === "" || options.some((o) => o.value === value);
  return (
    <select aria-label={t("value")} className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("choose")}</option>
      {!known && <option value={value}>{value}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * A text box where typing `{` offers the values available here (the event's
 * fields, earlier actions' results), filtered as you type; arrows and Enter
 * pick one. Placeholders that won't be there are flagged under it.
 */
export function PlaceholderText({
  id,
  value,
  onChange,
  sources,
  available,
  multiline = false,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  sources: readonly Source[];
  /** The paths usable here; null when anything goes. */
  available: readonly string[] | null;
  multiline?: boolean;
}) {
  const t = mod.useT();
  const box = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [menu, setMenu] = useState<{ start: number; filter: string } | null>(null);
  const [active, setActive] = useState(0);
  const sense = (text: string, caret: number) => {
    const before = text.slice(0, caret);
    const open = before.lastIndexOf("{");
    if (open < 0 || /[}\s]/.test(before.slice(open + 1))) return setMenu(null);
    setMenu({ start: open, filter: before.slice(open + 1) });
    setActive(0);
  };
  const options = menu ? sources.filter((s) => fold(`${s.value} ${s.label}`).includes(fold(menu.filter))) : [];
  const insert = (s: Source) => {
    if (!menu) return;
    const el = box.current;
    const caret = el?.selectionStart ?? value.length;
    // Text typed after the brace up to a closing one is replaced.
    const rest = value.slice(caret).replace(/^[\w.]*\}?/, "");
    onChange(value.slice(0, menu.start) + s.value + rest);
    setMenu(null);
    const at = menu.start + s.value.length;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at, at);
    });
  };
  const unknown = available ? [...new Set(placeholdersIn(value))].filter((p) => !isAvailable(p, available)) : [];
  const props = {
    ref: box,
    value,
    "aria-autocomplete": "list" as const,
    "aria-expanded": options.length > 0,
    "aria-invalid": unknown.length > 0 || undefined,
    ...(id ? { id } : {}),
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      onChange(e.target.value);
      sense(e.target.value, e.target.selectionStart ?? e.target.value.length);
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (!menu || options.length === 0) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((active + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        insert(options[active] ?? options[0]!);
      } else if (e.key === "Escape") setMenu(null);
    },
    onBlur: () => setMenu(null),
  };
  return (
    <div className="relative">
      {multiline ? <Textarea rows={3} {...props} /> : <Input {...props} />}
      {options.length > 0 && (
        <ul
          role="listbox"
          aria-label={t("insertValue")}
          className="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-md border bg-popover p-1 text-sm shadow-md"
        >
          {options.map((s, i) => (
            <li key={s.value}>
              <button
                type="button"
                role="option"
                aria-selected={i === active}
                className={`flex w-full items-baseline justify-between gap-3 rounded px-2 py-1 text-left ${i === active ? "bg-accent" : "hover:bg-accent"}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(s)}
              >
                {s.label}
                <code className="text-xs text-muted-foreground">{s.value}</code>
              </button>
            </li>
          ))}
        </ul>
      )}
      {unknown.length > 0 && (
        <p className="mt-1 text-xs text-destructive" role="alert">
          {t("unknownValues", { values: unknown.map((p) => `{${p}}`).join(", ") })}
        </p>
      )}
    </div>
  );
}

/** One param's field, fitting its kind; `{field}` placeholders from the event fit every kind. */
function ParamInput({
  param,
  value,
  onChange,
  sources,
  available,
}: {
  param: AutomationParam;
  value: unknown;
  onChange: (v: unknown) => void;
  sources: readonly Source[];
  available: readonly string[] | null;
}) {
  const t = mod.useT();
  const people = usePeople();
  const fitting = sources.filter((s) =>
    param.ref ? s.ref === param.ref : s.kind === param.kind || (param.kind === "people" && s.kind === "person") || (param.kind === "ref" && !!s.ref),
  );
  const text = typeof value === "string" ? value : value === undefined ? "" : String(value);
  const label = `${param.label}${param.required ? " *" : ""}`;
  const field = (control: ReactElement<{ id?: string }>, extra?: ReactNode) => (
    <>
      <Field label={label} {...(param.help ? { hint: param.help } : {})}>
        {control}
      </Field>
      {extra}
    </>
  );

  if (param.ref || param.kind === "ref")
    return <RecordPicker type={param.ref} label={label} value={text} onChange={onChange} asId={param.kind !== "ref"} sources={fitting} />;
  switch (param.kind) {
    case "longText":
      return field(<PlaceholderText multiline value={text} onChange={onChange} sources={sources} available={available} />);
    case "text":
      return field(<PlaceholderText value={text} onChange={onChange} sources={sources} available={available} />);
    case "choice":
      return field(
        <select className={selectClass} value={text} onChange={(e) => onChange(e.target.value)}>
          <option value="">{t("choose")}</option>
          {fitting.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
          {(param.choices ?? []).map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>,
      );
    case "boolean":
      return field(
        <select className={selectClass} value={text} onChange={(e) => onChange(e.target.value)}>
          <option value="" />
          <option value="true">{t("yes")}</option>
          <option value="false">{t("no")}</option>
          {fitting.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>,
      );
    case "person":
      return field(
        <select className={selectClass} value={text} onChange={(e) => onChange(e.target.value)}>
          <option value="">{t("choose")}</option>
          {fitting.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
          {(people ?? []).map((p) => (
            <option key={p.id} value={String(p.id)}>
              {p.name}
            </option>
          ))}
        </select>,
      );
    case "people": {
      const chosen = (Array.isArray(value) ? value : text ? text.split(",") : []).map((v) => String(v).trim()).filter(Boolean);
      const toggle = (v: string) => onChange(chosen.includes(v) ? chosen.filter((x) => x !== v) : [...chosen, v]);
      const options = [...fitting.map((s) => ({ value: s.value, label: s.label })), ...(people ?? []).map((p) => ({ value: String(p.id), label: p.name }))];
      return (
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">{label}</legend>
          {options.length === 0 ? (
            <Input aria-label={param.label} value={text} onChange={(e) => onChange(e.target.value)} />
          ) : (
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {options.map((o) => (
                <label key={o.value} className="flex items-center gap-1 text-sm">
                  <Checkbox checked={chosen.includes(o.value)} onCheckedChange={() => toggle(o.value)} />
                  {o.label}
                </label>
              ))}
            </div>
          )}
        </fieldset>
      );
    }
    default: {
      // Text, numbers, refs, languages: typed, with the fitting placeholders a click away.
      const id = `p-${param.key}`;
      return field(
        <Input
          value={text}
          list={fitting.length ? id : undefined}
          inputMode={param.kind === "number" ? "decimal" : undefined}
          onChange={(e) => onChange(e.target.value)}
        />,
        fitting.length > 0 && (
          <datalist id={id}>
            {fitting.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </datalist>
        ),
      );
    }
  }
}

function RuleEditor({
  rule,
  catalog,
  onSave,
  onCancel,
}: {
  rule?: Rule;
  catalog: Catalog;
  onSave: (input: RuleInput) => Promise<unknown>;
  onCancel: () => void;
}) {
  const t = mod.useT();
  const [name, setName] = useState(rule?.name ?? "");
  const [trigger, setTrigger] = useState(rule?.trigger ?? "");
  const [timing, setTiming] = useState<Timing>(rule?.timing ?? {});
  const [conditions, setConditions] = useState<ConditionDraft[]>(rule?.conditions.map((c) => ({ path: c.path, op: c.op, value: valueText(c.value) })) ?? []);
  const [actions, setActions] = useState<ActionDraft[]>(rule?.actions.map((a) => ({ type: a.type, params: { ...a.params } })) ?? [{ type: "", params: {} }]);
  const [incomplete, setIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const chosenTrigger = catalog.triggers.find((x) => x.key === trigger);
  const fields = chosenTrigger?.fields ?? [];
  const timed = chosenTrigger?.kind === "schedule" || chosenTrigger?.kind === "date" ? chosenTrigger.kind : null;

  const setCondition = (i: number, change: Partial<ConditionDraft>) => setConditions(conditions.map((c, j) => (j === i ? { ...c, ...change } : c)));
  /** Another field: the comparison and value start over when they don't fit it. */
  const changePath = (i: number, path: string) => {
    const ops = opsFor(fields.find((f) => f.path === path));
    const c = conditions[i]!;
    setCondition(i, ops.includes(c.op) ? { path } : { path, op: ops[0]!, value: "" });
  };
  const setAction = (i: number, change: Partial<ActionDraft>) => setActions(actions.map((a, j) => (j === i ? { ...a, ...change } : a)));
  /** What action `i` can fill in: the event's fields, then what earlier actions returned. */
  const sourcesFor = (i: number): Source[] => {
    const fromEvent = fields.map((f) => ({
      value: `{${f.path}}`,
      label: t("fromEvent", { label: f.label }),
      ...(f.kind ? { kind: f.kind } : {}),
      ...(f.ref ? { ref: f.ref } : {}),
    }));
    const earlier = actions.slice(0, i).flatMap((a, j) => {
      const returns = catalog.actions.find((x) => x.key === a.type)?.returns ?? [];
      // Only the latest result is `last`; earlier ones are `steps.<n>`.
      return returns.map((f) => ({
        value: j === i - 1 ? `{last.${f.path}}` : `{steps.${j}.${f.path}}`,
        label: t("fromStep", { n: j + 1, label: f.label }),
        ...(f.kind ? { kind: f.kind } : {}),
        ...(f.ref ? { ref: f.ref } : {}),
      }));
    });
    return [...fromEvent, ...earlier];
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const chosen = actions.filter((a) => a.type);
    if (!name.trim() || !trigger || chosen.length === 0) return setIncomplete(true);
    setIncomplete(false);
    setBusy(true);
    await onSave({
      name: name.trim(),
      trigger,
      ...(timed ? { timing } : {}),
      conditions: conditions
        .filter((c) => c.path.trim())
        .map((c) => ({ path: c.path.trim(), op: c.op, ...(c.op === "exists" ? {} : { value: parseValue(c.op, c.value) }) })),
      actions: chosen.map((a) => {
        const known = catalog.actions.find((x) => x.key === a.type)?.params ?? [];
        return {
          type: a.type,
          params: Object.fromEntries(known.flatMap((p) => (a.params[p.key] === undefined || a.params[p.key] === "" ? [] : [[p.key, a.params[p.key]]]))),
        };
      }),
    });
    setBusy(false);
  };

  return (
    <form className="space-y-5" aria-label={rule ? t("edit") : t("new")} onSubmit={(e) => void submit(e)}>
      <Field label={t("name")}>
        <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      </Field>

      <fieldset className="space-y-2 rounded-md border border-l-4 border-l-sky-500 p-3">
        <legend className="px-1 text-sm font-semibold">{t("when")}</legend>
        <SourceSelect
          label={t("trigger")}
          placeholder={t("chooseTrigger")}
          items={catalog.triggers}
          value={trigger}
          onChange={(key) => {
            setTrigger(key);
            const kind = catalog.triggers.find((x) => x.key === key)?.kind;
            setTiming(kind === "schedule" ? { every: "week", days: [0], time: "08:00" } : kind === "date" ? { offsetDays: 0, time: "08:00" } : {});
          }}
        />
        {timed && <TimingEditor kind={timed} timing={timing} onChange={setTiming} />}
      </fieldset>

      <fieldset className="space-y-2 rounded-md border border-l-4 border-l-violet-500 p-3">
        <legend className="px-1 text-sm font-semibold">{t("if")}</legend>
        {conditions.length === 0 && <p className="text-sm text-muted-foreground">{t("noConditions")}</p>}
        {conditions.map((c, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2" data-condition={i}>
            {fields.length > 0 && !(c.path && !fields.some((f) => f.path === c.path)) ? (
              <select aria-label={t("field")} className={selectClass} value={c.path} onChange={(e) => changePath(i, e.target.value)}>
                <option value="" />
                {fields.map((f) => (
                  <option key={f.path} value={f.path}>
                    {f.label}
                  </option>
                ))}
              </select>
            ) : (
              <Input aria-label={t("field")} value={c.path} maxLength={80} className="h-9 w-40" onChange={(e) => setCondition(i, { path: e.target.value })} />
            )}
            <select aria-label={t("op")} className={selectClass} value={c.op} onChange={(e) => setCondition(i, { op: e.target.value as Op })}>
              {(() => {
                const field = fields.find((f) => f.path === c.path);
                const ops = opsFor(field);
                // A rule saved with a comparison that no longer fits still shows it.
                return (ops.includes(c.op) ? ops : [...ops, c.op]).map((op) => (
                  <option key={op} value={op}>
                    {opLabel(t, op, field)}
                  </option>
                ));
              })()}
            </select>
            <ConditionValue field={fields.find((f) => f.path === c.path)} op={c.op} value={c.value} onChange={(value) => setCondition(i, { value })} />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={t("removeCondition")}
              onClick={() => setConditions(conditions.filter((_, j) => j !== i))}
            >
              ×
            </Button>
          </div>
        ))}
        {conditions.length > 0 && <p className="text-xs text-muted-foreground">{t("hint.value")}</p>}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => setConditions([...conditions, { path: fields[0]?.path ?? "", op: opsFor(fields[0])[0]!, value: "" }])}
        >
          {t("addCondition")}
        </Button>
      </fieldset>

      {actions.map((a, i) => {
        const chosen = catalog.actions.find((x) => x.key === a.type);
        const sources = sourcesFor(i);
        return (
          <fieldset key={i} className="space-y-2 rounded-md border border-l-4 border-l-emerald-500 p-3" data-action={i}>
            <legend className="px-1 text-sm font-semibold">{actions.length > 1 ? t("thenN", { n: i + 1 }) : t("then")}</legend>
            <div className="flex items-center gap-2">
              <SourceSelect
                label={t("action")}
                placeholder={t("chooseAction")}
                items={catalog.actions}
                value={a.type}
                onChange={(type) => setAction(i, { type, params: {} })}
              />
              {actions.length > 1 && (
                <Button type="button" size="sm" variant="ghost" aria-label={t("removeAction")} onClick={() => setActions(actions.filter((_, j) => j !== i))}>
                  ×
                </Button>
              )}
            </div>
            {chosen?.params.map((p) => (
              <ParamInput
                key={p.key}
                param={p}
                value={a.params[p.key]}
                sources={sources}
                available={trigger ? availablePaths(catalog, trigger, actions, i) : null}
                onChange={(v) => setAction(i, { params: { ...a.params, [p.key]: v } })}
              />
            ))}
            {chosen && chosen.params.length > 0 && sources.length > 0 && (
              <p className="text-xs text-muted-foreground">{t("hint.params", { example: sources[0]!.value })}</p>
            )}
          </fieldset>
        );
      })}
      <Button type="button" size="sm" variant="secondary" onClick={() => setActions([...actions, { type: "", params: {} }])} disabled={actions.length >= 10}>
        {t("addAction")}
      </Button>

      {incomplete && <Problem>{t("incomplete")}</Problem>}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {t("save")}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}

/** The rules web module: the automation page, a nav entry and `RecordRules` for other modules' pages. */
export const rulesWeb = mod.define({
  pages: { rules: RulesPage },
  components: { RecordRules },
  nav: [{ label: (t) => t("nav"), to: rulesContract.pages.rules, order: 80 }],
});
export default rulesWeb;
