/**
 * The rules web part: the automation page, where admins combine the app's
 * triggers and actions into rules, switch them on and off and read their
 * runs. Install `rulesWeb` with the app's web modules.
 */
import { formatDateTime } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, useCan, webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Badge, Button, Checkbox, Field, Input, StatusBadge, type StatusTone } from "@hakeee/ui";
import { useState, type ReactNode, type SubmitEvent } from "react";
import { rulesContract, type Condition, type Rule, type RuleAction } from "./contract.js";
import { rulesStrings } from "./strings.js";

export { rulesStrings } from "./strings.js";

const mod = webModule({ contract: rulesContract, strings: rulesStrings });
type T = ReturnType<typeof mod.useT>;
type Op = Condition["op"];
const OPS: readonly Op[] = ["eq", "neq", "in", "contains", "startsWith", "exists"];
const RUN_TONES: Record<"ok" | "failed" | "skipped", StatusTone> = { ok: "ok", failed: "error", skipped: "idle" };
const selectClass = "h-9 rounded-md border border-input bg-background px-2 text-sm";
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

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

// --- page -----------------------------------------------------------------------------

function RulesPage() {
  const t = mod.useT();
  const rules = mod.useModule(rulesContract);
  const list = rules.queries.list.useQuery({});
  const catalog = rules.queries.catalog.useQuery({});
  const mayEdit = useCan("rules:save");
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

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
      {mayEdit && editing === null && <Button onClick={() => setEditing("new")}>{t("new")}</Button>}
      <Problem>{problem}</Problem>
      {editing === "new" && catalog.data && <RuleEditor catalog={catalog.data} onSave={save(undefined)} onCancel={() => setEditing(null)} />}
      {list.isPending || catalog.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : list.isError ? (
        <Problem>{problemText(t, list.error)}</Problem>
      ) : list.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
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
      )}
    </main>
  );
}

type Catalog = { triggers: { key: string; label: string; fields: string[] }[]; actions: { key: string; label: string; params: string[] }[] };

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
  const trigger = catalog?.triggers.find((x) => x.key === rule.trigger)?.label ?? rule.trigger;
  const actions = rule.actions.map((a) => catalog?.actions.find((x) => x.key === a.type)?.label ?? a.type);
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
      <p className="text-muted-foreground">
        {t("when")} <span className="text-foreground">{trigger}</span>
        {rule.conditions.length > 0 &&
          ` · ${t("if")} ${rule.conditions.map((c) => `${c.path} ${t(`op.${c.op}`)}${c.op === "exists" ? "" : ` ${valueText(c.value)}`}`).join(", ")}`}
        {" · "}
        {t("then")} <span className="text-foreground">{actions.join(", ")}</span>
      </p>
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
  conditions: Condition[];
  actions: RuleAction[];
}
type ConditionDraft = { path: string; op: Op; value: string };
type ActionDraft = { type: string; params: Record<string, string> };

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
  const [conditions, setConditions] = useState<ConditionDraft[]>(rule?.conditions.map((c) => ({ path: c.path, op: c.op, value: valueText(c.value) })) ?? []);
  const [actions, setActions] = useState<ActionDraft[]>(
    rule?.actions.map((a) => ({ type: a.type, params: Object.fromEntries(Object.entries(a.params).map(([k, v]) => [k, String(v ?? "")])) })) ?? [
      { type: "", params: {} },
    ],
  );
  const [incomplete, setIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const fields = catalog.triggers.find((x) => x.key === trigger)?.fields ?? [];

  const setCondition = (i: number, change: Partial<ConditionDraft>) => setConditions(conditions.map((c, j) => (j === i ? { ...c, ...change } : c)));
  const setAction = (i: number, change: Partial<ActionDraft>) => setActions(actions.map((a, j) => (j === i ? { ...a, ...change } : a)));

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const chosen = actions.filter((a) => a.type);
    if (!name.trim() || !trigger || chosen.length === 0) return setIncomplete(true);
    setIncomplete(false);
    setBusy(true);
    await onSave({
      name: name.trim(),
      trigger,
      conditions: conditions
        .filter((c) => c.path.trim())
        .map((c) => ({ path: c.path.trim(), op: c.op, ...(c.op === "exists" ? {} : { value: parseValue(c.op, c.value) }) })),
      actions: chosen.map((a) => {
        const known = catalog.actions.find((x) => x.key === a.type)?.params ?? [];
        return { type: a.type, params: Object.fromEntries(known.map((p) => [p, a.params[p] ?? ""])) };
      }),
    });
    setBusy(false);
  };

  return (
    <form className="space-y-5" aria-label={rule ? t("edit") : t("new")} onSubmit={(e) => void submit(e)}>
      <Field label={t("name")}>
        <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      </Field>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">{t("when")}</legend>
        <select aria-label={t("trigger")} className={selectClass} value={trigger} onChange={(e) => setTrigger(e.target.value)}>
          <option value="">{t("chooseTrigger")}</option>
          {catalog.triggers.map((x) => (
            <option key={x.key} value={x.key}>
              {x.label}
            </option>
          ))}
        </select>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">{t("if")}</legend>
        {conditions.length === 0 && <p className="text-sm text-muted-foreground">{t("noConditions")}</p>}
        {conditions.map((c, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2" data-condition={i}>
            {fields.length > 0 && !(c.path && !fields.includes(c.path)) ? (
              <select aria-label={t("field")} className={selectClass} value={c.path} onChange={(e) => setCondition(i, { path: e.target.value })}>
                <option value="" />
                {fields.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            ) : (
              <Input aria-label={t("field")} value={c.path} maxLength={80} className="h-9 w-40" onChange={(e) => setCondition(i, { path: e.target.value })} />
            )}
            <select aria-label={t("op")} className={selectClass} value={c.op} onChange={(e) => setCondition(i, { op: e.target.value as Op })}>
              {OPS.map((op) => (
                <option key={op} value={op}>
                  {t(`op.${op}`)}
                </option>
              ))}
            </select>
            {c.op !== "exists" && (
              <Input aria-label={t("value")} value={c.value} className="h-9 w-48" onChange={(e) => setCondition(i, { value: e.target.value })} />
            )}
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
        <Button type="button" size="sm" variant="secondary" onClick={() => setConditions([...conditions, { path: fields[0] ?? "", op: "eq", value: "" }])}>
          {t("addCondition")}
        </Button>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">{t("then")}</legend>
        {actions.map((a, i) => {
          const params = catalog.actions.find((x) => x.key === a.type)?.params ?? [];
          return (
            <div key={i} className="space-y-2 rounded-md border p-3" data-action={i}>
              <div className="flex items-center gap-2">
                <select aria-label={t("action")} className={selectClass} value={a.type} onChange={(e) => setAction(i, { type: e.target.value })}>
                  <option value="">{t("chooseAction")}</option>
                  {catalog.actions.map((x) => (
                    <option key={x.key} value={x.key}>
                      {x.label}
                    </option>
                  ))}
                </select>
                {actions.length > 1 && (
                  <Button type="button" size="sm" variant="ghost" aria-label={t("removeAction")} onClick={() => setActions(actions.filter((_, j) => j !== i))}>
                    ×
                  </Button>
                )}
              </div>
              {params.map((p) => (
                <Field key={p} label={p}>
                  <Input value={a.params[p] ?? ""} onChange={(e) => setAction(i, { params: { ...a.params, [p]: e.target.value } })} />
                </Field>
              ))}
              {params.length > 0 && fields.length > 0 && (
                <p className="text-xs text-muted-foreground">{t("hint.params", { example: `{${fields[0]}}`, fields: fields.join(", ") })}</p>
              )}
            </div>
          );
        })}
        <Button type="button" size="sm" variant="secondary" onClick={() => setActions([...actions, { type: "", params: {} }])} disabled={actions.length >= 10}>
          {t("addAction")}
        </Button>
      </fieldset>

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

/** The rules web module: the automation page and a nav entry. */
export const rulesWeb = mod.define({
  pages: { rules: RulesPage },
  nav: [{ label: (t) => t("nav"), to: rulesContract.pages.rules, order: 80 }],
});
export default rulesWeb;
