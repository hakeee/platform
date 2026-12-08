/**
 * The custom fields web part: the settings page (each record type's fields,
 * for `fields:manage`) and `CustomFields` for a record's page:
 *
 * ```tsx
 * <mod.Component of={fieldsContract.components.CustomFields} target={`client:${id}`} />
 * ```
 */
import { formatDate } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, useCan, webModule } from "@hakeee/module-host/web";
import { answerText, checkAnswers, type FormField } from "@hakeee/module-kit/forms";
import { Alert, AlertDescription, Button, fieldsComplete, FormFields, FormFieldsEditor, type FormValues } from "@hakeee/ui";
import { useState } from "react";
import { CUSTOM_KINDS, fieldsContract, type CustomFieldsProps, type Definition } from "./contract.js";
import { fieldsStrings } from "./strings.js";

export { fieldsStrings } from "./strings.js";

const mod = webModule({ contract: fieldsContract, strings: fieldsStrings });
type T = ReturnType<typeof mod.useT>;

const problemText = (t: T, error: unknown) => (error instanceof ModuleRpcError && error.status === 403 ? t("error.forbidden") : t("error.other"));
const formLabels = (t: T) => ({ required: t("form.required"), choose: t("form.choose"), yes: t("form.yes"), no: t("form.no") });

function Problem({ text }: { text: string | null }) {
  return text ? (
    <Alert variant="destructive">
      <AlertDescription>{text}</AlertDescription>
    </Alert>
  ) : null;
}

function SettingsPage() {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(fieldsContract);
  const definitions = api.queries.definitions.useQuery({ language });
  const may = useCan("fields:manage");
  return (
    <main className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
        {!may && <p className="text-sm text-muted-foreground">{t("readOnly")}</p>}
      </header>
      {(definitions.data ?? []).map((d) => (
        <TypeFields key={`${d.type}:${JSON.stringify(d.fields)}`} definition={d} may={may} />
      ))}
    </main>
  );
}

function TypeFields({ definition, may }: { definition: Definition; may: boolean }) {
  const t = mod.useT();
  const api = mod.useModule(fieldsContract);
  const [fields, setFields] = useState<FormField[]>(definition.fields);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const dirty = JSON.stringify(fields) !== JSON.stringify(definition.fields);
  const save = async () => {
    setProblem(null);
    try {
      await api.commands.saveDefinitions.call({ type: definition.type, fields });
      await api.invalidateAll();
      setSaved(true);
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };
  return (
    <section className="max-w-2xl space-y-3 rounded-lg border p-4" aria-label={definition.label}>
      <h2 className="text-lg font-semibold">{definition.label}</h2>
      {may ? (
        <>
          <FormFieldsEditor
            fields={fields}
            onChange={(f) => {
              setSaved(false);
              setFields(f as FormField[]);
            }}
            kinds={CUSTOM_KINDS}
            keyPrefix="f"
            labels={{
              kinds: Object.fromEntries(CUSTOM_KINDS.map((k) => [k, t(`kind.${k}`)])) as Record<(typeof CUSTOM_KINDS)[number], string>,
              label: t("editor.label"),
              choices: t("editor.choices"),
              help: t("editor.help"),
              required: t("editor.required"),
              kind: t("editor.kind"),
              add: t("editor.add"),
              up: t("editor.up"),
              down: t("editor.down"),
              remove: t("editor.remove"),
              empty: t("editor.empty"),
            }}
          />
          <Problem text={problem} />
          <div className="flex items-center gap-3">
            <Button disabled={!dirty || !fieldsComplete(fields)} onClick={() => void save()}>
              {t("save")}
            </Button>
            {saved && !dirty && (
              <span className="text-sm text-muted-foreground" role="status">
                {t("saved")}
              </span>
            )}
          </div>
        </>
      ) : definition.fields.length ? (
        <ul className="list-disc pl-5 text-sm">
          {definition.fields.map((f) => (
            <li key={f.key}>
              {f.label} <span className="text-muted-foreground">({t(`kind.${f.kind}` as "kind.text")})</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{t("editor.empty")}</p>
      )}
    </section>
  );
}

/** A record's custom fields: their values, and editing them in place (for those who may change the record). */
export function CustomFields({ target, title }: CustomFieldsProps) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(fieldsContract);
  const data = api.queries.values.useQuery({ ref: target });
  const [editing, setEditing] = useState<FormValues | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const v = data.data;
  if (!v) return null;
  const yesNo = { yes: t("form.yes"), no: t("form.no") };
  const show = (f: FormField) => {
    const value = v.values[f.key];
    if (value === undefined) return t("empty");
    return f.kind === "date" && typeof value === "string" ? formatDate(value, language) : answerText(f, value, yesNo);
  };
  const save = async () => {
    if (!editing) return;
    const { problems } = checkAnswers(
      v.fields.map((f) => ({ ...f, required: false })),
      editing,
    );
    setErrors(Object.fromEntries(problems.map((p) => [p.key, t("form.invalid")])));
    if (problems.length) return;
    setProblem(null);
    try {
      // Every field: set what has a value, clear what was emptied.
      await api.commands.setValues.call({ ref: target, values: Object.fromEntries(v.fields.map((f) => [f.key, editing[f.key] ?? null])) });
      await api.queries.values.invalidate({ ref: target });
      setEditing(null);
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };

  return (
    <section className="space-y-3" aria-label={title ?? t("details")}>
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">{title ?? t("details")}</h2>
        {v.fields.length > 0 && editing === null && (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setEditing({ ...v.values })}>
            {t("edit")}
          </Button>
        )}
      </div>
      {!v.fields.length ? (
        <p className="text-sm text-muted-foreground">
          {t("none")} {t("noneHint")}
        </p>
      ) : editing ? (
        <form
          className="max-w-xl space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <FormFields fields={v.fields} values={editing} onChange={setEditing} errors={errors} labels={formLabels(t)} />
          <Problem text={problem} />
          <div className="flex gap-2">
            <Button type="submit" size="sm">
              {t("save")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
              {t("cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
          {v.fields.map((f) => (
            <div key={f.key} className="contents">
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd className="whitespace-pre-wrap">{show(f)}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

/** The custom fields web module: the settings page, a nav entry and `CustomFields`. */
export const fieldsWeb = mod.define({
  pages: { settings: SettingsPage },
  components: { CustomFields },
  nav: [{ label: (t) => t("nav"), to: fieldsContract.pages.settings, order: 92 }],
});
export default fieldsWeb;
