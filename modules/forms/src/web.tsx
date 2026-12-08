/**
 * The forms web part: the forms page, one form's page (what was filled in,
 * filling it in, building its fields) and `RecordForms` for another module's
 * record page. Others show it through the contract:
 *
 * ```tsx
 * <mod.Component of={formsContract.components.RecordForms} about={`client:${id}`} />
 * ```
 */
import { formatDate, formatDateTime } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { Link, ModuleRpcError, PersonName, useCan, useNavigate, webModule, type PageProps } from "@hakeee/module-host/web";
import { answerText, checkAnswers, FIELD_KINDS, type FieldKind, type FormField } from "@hakeee/module-kit/forms";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Field,
  FormFields,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  type FormValues,
} from "@hakeee/ui";
import { useState, type SubmitEvent } from "react";
import { formsContract, type Form, type RecordFormsProps, type Submission } from "./contract.js";
import { formsStrings } from "./strings.js";

export { formsStrings } from "./strings.js";

const mod = webModule({ contract: formsContract, strings: formsStrings });
type T = ReturnType<typeof mod.useT>;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const selectClass = "h-10 rounded-md border border-input bg-background px-2 text-sm";

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError && error.status === 403) return t("error.forbidden");
  return t("error.other");
}
const fieldLabels = (t: T) => ({ required: t("form.required"), signHint: t("form.signHint"), choose: t("form.choose"), yes: t("form.yes"), no: t("form.no") });

function Problem({ text }: { text: string | null }) {
  return text ? (
    <Alert variant="destructive">
      <AlertDescription>{text}</AlertDescription>
    </Alert>
  ) : null;
}

// --- the forms page ---------------------------------------------------------------------

function FormsPage() {
  const t = mod.useT();
  const api = mod.useModule(formsContract);
  const may = useCan("forms:manage");
  const go = useNavigate();
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const forms = api.queries.forms.useQuery({ includeArchived: archived });
  const list = forms.data ?? [];
  return (
    <main className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={archived} onCheckedChange={(v) => setArchived(v === true)} />
          {t("showArchived")}
        </label>
        {may && (
          <Button className="ml-auto" size="sm" onClick={() => setCreating(true)}>
            {t("newForm")}
          </Button>
        )}
      </div>
      {forms.isSuccess && !list.length ? (
        <EmptyState title={t("noForms")}>{t("noFormsHint")}</EmptyState>
      ) : (
        <ul className="divide-y rounded-lg border">
          {list.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-3 p-3">
              <Link
                to={formsContract.pages.form}
                params={{ id: f.id }}
                className={f.archived ? "font-medium text-muted-foreground line-through" : "font-medium hover:underline"}
              >
                {f.name}
              </Link>
              {f.portal && <Badge variant="secondary">{t("portal")}</Badge>}
              <span className="text-sm text-muted-foreground">{t.plural("submissionCount", f.submissions)}</span>
            </li>
          ))}
        </ul>
      )}
      <NewFormDialog open={creating} onClose={() => setCreating(false)} onCreated={(id) => go(formsContract.pages.form, { id })} />
    </main>
  );
}

function NewFormDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: number) => void }) {
  const t = mod.useT();
  const api = mod.useModule(formsContract);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    try {
      const form = await api.commands.saveForm.call({ name });
      await api.invalidateAll();
      setName("");
      onClose();
      onCreated(form.id);
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form className="space-y-3" onSubmit={(e) => void submit(e)}>
          <DialogHeader>
            <DialogTitle>{t("newForm")}</DialogTitle>
          </DialogHeader>
          <Field label={t("name")}>
            <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
          </Field>
          <Problem text={problem} />
          <DialogFooter>
            <Button type="submit" disabled={!name.trim()}>
              {t("newForm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- one form ---------------------------------------------------------------------------

function FormPage({ params }: PageProps<typeof formsContract.pages.form>) {
  const t = mod.useT();
  const api = mod.useModule(formsContract);
  const may = useCan("forms:manage");
  const form = api.queries.form.useQuery({ id: params.id });
  if (form.isError) return <Problem text={problemText(t, form.error)} />;
  if (!form.data) return null;
  const f = form.data;
  return (
    <main className="space-y-4">
      <Link to={formsContract.pages.forms} className="text-sm text-muted-foreground hover:underline">
        {t("back")}
      </Link>
      <header className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">{f.name}</h1>
        {f.portal && <Badge variant="secondary">{t("portal")}</Badge>}
        {f.archived && <Badge variant="outline">{t("archived")}</Badge>}
      </header>
      {f.description && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{f.description}</p>}
      <Tabs defaultValue={f.fields.length || !may ? "submissions" : "build"}>
        <TabsList>
          <TabsTrigger value="submissions">{t("tab.submissions")}</TabsTrigger>
          {!f.archived && f.fields.length > 0 && <TabsTrigger value="fill">{t("tab.fill")}</TabsTrigger>}
          {may && <TabsTrigger value="build">{t("tab.build")}</TabsTrigger>}
        </TabsList>
        <TabsContent value="submissions" className="pt-4">
          <SubmissionList formId={f.id} />
        </TabsContent>
        <TabsContent value="fill" className="pt-4">
          <FillIn key={f.version} form={f} />
        </TabsContent>
        {may && (
          <TabsContent value="build" className="pt-4">
            <Builder key={`${f.id}-${f.version}`} form={f} />
          </TabsContent>
        )}
      </Tabs>
    </main>
  );
}

/** Filling a form in: checked here as the server will, then saved (about a record, when given). */
function FillIn({ form, about, onDone }: { form: Form; about?: string; onDone?: () => void }) {
  const t = mod.useT();
  const api = mod.useModule(formsContract);
  const [values, setValues] = useState<FormValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSaved(false);
    const { problems } = checkAnswers(form.fields, values);
    setErrors(Object.fromEntries(problems.map((p) => [p.key, t(p.problem === "required" ? "form.missing" : "form.invalid")])));
    if (problems.length) return setProblem(t("form.fix"));
    setBusy(true);
    setProblem(null);
    try {
      await api.commands.submit.call({ formId: form.id, ...(about ? { about } : {}), answers: values });
      await api.invalidateAll();
      setValues({});
      setSaved(true);
      onDone?.();
    } catch (error) {
      setProblem(problemText(t, error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="max-w-xl space-y-4" aria-label={form.name} onSubmit={(e) => void submit(e)}>
      <FormFields fields={form.fields} values={values} onChange={setValues} errors={errors} disabled={busy} labels={fieldLabels(t)} />
      <Problem text={problem} />
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={busy}>
          {t("send")}
        </Button>
        {saved && (
          <span className="text-sm text-muted-foreground" role="status">
            {t("saved")}
          </span>
        )}
      </div>
    </form>
  );
}

/** What was filled in, of a form or about a record, newest first; each opens to its answers. */
function SubmissionList({ formId, about }: { formId?: number; about?: string }) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(formsContract);
  const list = api.queries.submissions.useQuery({ ...(formId === undefined ? {} : { formId }), ...(about ? { about } : {}) });
  const [open, setOpen] = useState<Submission | null>(null);
  const items = list.data ?? [];
  if (list.isSuccess && !items.length) return <p className="text-sm text-muted-foreground">{t("nothingYet")}</p>;
  return (
    <>
      <ul className="divide-y rounded-lg border">
        {items.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm">
            <span className="font-medium">{s.formName}</span>
            <span className="text-muted-foreground">{formatDateTime(s.createdAt, language, zone())}</span>
            <span className="text-muted-foreground">
              {s.via === "portal" ? t("viaPortal") : s.submittedBy !== null ? <PersonName id={s.submittedBy} /> : t("viaStaff")}
            </span>
            {s.signedBy && <Badge variant="secondary">{t("signedBy", { name: s.signedBy })}</Badge>}
            {s.about && !about && <span className="text-muted-foreground">{s.about}</span>}
            <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setOpen(s)}>
              {t("open")}
            </Button>
          </li>
        ))}
      </ul>
      <SubmissionDialog submission={open} onClose={() => setOpen(null)} />
    </>
  );
}

function SubmissionDialog({ submission, onClose }: { submission: Submission | null; onClose: () => void }) {
  return (
    <Dialog open={submission !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        {submission && <SubmissionView key={submission.id} submission={submission} onDone={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function SubmissionView({ submission: s, onDone }: { submission: Submission; onDone: () => void }) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(formsContract);
  const manager = useCan("forms:manageAll");
  const [verified, setVerified] = useState<boolean | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const yesNo = { yes: t("form.yes"), no: t("form.no") };
  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>{s.formName}</DialogTitle>
      </DialogHeader>
      <p className="text-sm text-muted-foreground">
        {formatDateTime(s.createdAt, language, zone())} · {s.via === "portal" ? t("viaPortal") : t("viaStaff")}
        {s.about && ` · ${t("about")} ${s.about}`}
      </p>
      <dl className="space-y-3 text-sm">
        {s.fields
          .filter((f) => f.kind !== "info")
          .map((f) => (
            <div key={f.key}>
              <dt className="font-medium">{f.label}</dt>
              <dd className={f.kind === "signature" ? "font-serif text-lg italic" : "whitespace-pre-wrap text-muted-foreground"}>
                {answerText(f, s.answers[f.key], yesNo) || "—"}
              </dd>
            </div>
          ))}
      </dl>
      {verified !== null && (
        <Alert variant={verified ? "success" : "destructive"}>
          <AlertDescription>{verified ? t("valid") : t("invalid")}</AlertDescription>
        </Alert>
      )}
      <Problem text={problem} />
      <DialogFooter className="flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void api.queries.verify.fetch({ id: s.id }).then((r) => setVerified(r.valid))}>
          {t("verify")}
        </Button>
        {manager &&
          (confirming ? (
            <>
              <span className="self-center text-sm">{t("confirmRemove")}</span>
              <Button
                variant="destructive"
                onClick={async () => {
                  try {
                    await api.commands.removeSubmission.call({ id: s.id });
                    await api.invalidateAll();
                    onDone();
                  } catch (error) {
                    setProblem(problemText(t, error));
                  }
                }}
              >
                {t("remove")}
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => setConfirming(true)}>
              {t("remove")}
            </Button>
          ))}
      </DialogFooter>
    </div>
  );
}

/** A form's name, settings and fields, edited together and saved at once; a preview below. */
function Builder({ form }: { form: Form }) {
  const t = mod.useT();
  const api = mod.useModule(formsContract);
  const [draft, setDraft] = useState({ name: form.name, description: form.description, portal: form.portal, archived: form.archived });
  const [fields, setFields] = useState<FormField[]>(form.fields);
  const [kind, setKind] = useState<FieldKind>("text");
  const [preview, setPreview] = useState<FormValues>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const nextKey = () => {
    for (let n = fields.length + 1; ; n++) if (!fields.some((f) => f.key === `q${n}`)) return `q${n}`;
  };
  const change = (i: number, patch: Partial<FormField>) => setFields(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const move = (i: number, by: number) => {
    const next = [...fields];
    const [f] = next.splice(i, 1);
    next.splice(i + by, 0, f!);
    setFields(next);
  };
  const usable = fields.every((f) => f.label.trim() && (!(f.kind === "choice" || f.kind === "multiChoice") || f.choices?.length));
  const save = async () => {
    setProblem(null);
    setSaved(false);
    try {
      await api.commands.saveForm.call({ id: form.id, ...draft, fields });
      await api.invalidateAll();
      setSaved(true);
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <div className="space-y-4">
        <Field label={t("name")}>
          <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={200} />
        </Field>
        <Field label={t("description")}>
          <Textarea rows={2} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} maxLength={5000} />
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={draft.portal} onCheckedChange={(v) => setDraft({ ...draft, portal: v === true })} className="mt-0.5" />
          <span>
            {t("portal")}
            <span className="block text-xs text-muted-foreground">{t("portalHint")}</span>
          </span>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={draft.archived} onCheckedChange={(v) => setDraft({ ...draft, archived: v === true })} />
          {t("archiveIt")}
        </label>

        <h2 className="pt-2 text-lg font-semibold">{t("fields")}</h2>
        {!fields.length && <p className="text-sm text-muted-foreground">{t("noFields")}</p>}
        <ol className="space-y-3">
          {fields.map((f, i) => (
            <li key={f.key} className="space-y-2 rounded-lg border p-3" aria-label={f.label || t(`kind.${f.kind}`)}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">{t(`kind.${f.kind}`)}</Badge>
                <span className="ml-auto flex gap-1">
                  <Button size="sm" variant="ghost" className="h-7 px-2" aria-label={t("up")} disabled={i === 0} onClick={() => move(i, -1)}>
                    ↑
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 px-2" aria-label={t("down")} disabled={i === fields.length - 1} onClick={() => move(i, 1)}>
                    ↓
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2"
                    aria-label={t("removeField")}
                    onClick={() => setFields(fields.filter((_, j) => j !== i))}
                  >
                    ×
                  </Button>
                </span>
              </div>
              <Field label={t("label")}>
                <Input value={f.label} onChange={(e) => change(i, { label: e.target.value })} maxLength={300} />
              </Field>
              {(f.kind === "choice" || f.kind === "multiChoice") && (
                <Field label={t("choices")}>
                  <Textarea
                    rows={3}
                    value={(f.choices ?? []).join("\n")}
                    onChange={(e) => {
                      const choices = e.target.value.split("\n").map((c) => c.trim());
                      change(i, { choices: e.target.value.endsWith("\n") ? choices : choices.filter(Boolean) });
                    }}
                  />
                </Field>
              )}
              <Field label={f.kind === "info" ? t("helpInfo") : t("help")}>
                <Textarea
                  rows={f.kind === "info" ? 3 : 1}
                  value={f.help ?? ""}
                  onChange={(e) => change(i, { help: e.target.value || undefined })}
                  maxLength={5000}
                />
              </Field>
              {f.kind !== "info" && (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={!!f.required} onCheckedChange={(v) => change(i, { required: v === true || undefined })} />
                  {t("required")}
                </label>
              )}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-end gap-2">
          <Field label={t("kind")}>
            <select className={selectClass} value={kind} onChange={(e) => setKind(e.target.value as FieldKind)}>
              {FIELD_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`kind.${k}`)}
                </option>
              ))}
            </select>
          </Field>
          <Button
            variant="secondary"
            onClick={() =>
              setFields([
                ...fields,
                {
                  key: nextKey(),
                  label: "",
                  kind,
                  ...(kind === "choice" || kind === "multiChoice" ? { choices: [] } : {}),
                  ...(kind === "signature" ? { required: true } : {}),
                },
              ])
            }
          >
            {t("addField")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t("versionNote")}</p>
        <Problem text={problem} />
        <div className="flex items-center gap-3">
          <Button onClick={() => void save()} disabled={!draft.name.trim() || !usable}>
            {t("saveForm")}
          </Button>
          {saved && (
            <span className="text-sm text-muted-foreground" role="status">
              {t("saved")}
            </span>
          )}
        </div>
      </div>
      <section className="space-y-3" aria-label={t("preview")}>
        <h2 className="text-lg font-semibold">{t("preview")}</h2>
        <div className="rounded-lg border p-4">
          <FormFields fields={fields.filter((f) => f.label.trim())} values={preview} onChange={setPreview} labels={fieldLabels(t)} />
        </div>
      </section>
    </div>
  );
}

// --- on a record's page -----------------------------------------------------------------

/** Forms about one record: what was filled in, filling one in, asking the client to in their portal. */
export function RecordForms({ about, request = true, title }: RecordFormsProps) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(formsContract);
  const forms = api.queries.forms.useQuery({});
  const requests = api.queries.requests.useQuery({ about }, { enabled: request });
  const [filling, setFilling] = useState<number | "">("");
  const [asking, setAsking] = useState<number | "">("");
  const [due, setDue] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const list = (forms.data ?? []).filter((f) => f.fields.length > 0);
  const portalForms = list.filter((f) => f.portal);
  const form = list.find((f) => f.id === filling);
  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      await api.invalidateAll();
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };

  return (
    <section className="space-y-4" aria-label={title ?? t("title")}>
      <h2 className="text-lg font-semibold">{title ?? t("title")}</h2>
      <SubmissionList about={about} />

      <div className="space-y-3 rounded-lg border p-3">
        <Field label={t("fillIn")}>
          <select className={selectClass} value={filling} onChange={(e) => setFilling(e.target.value ? Number(e.target.value) : "")}>
            <option value="">{t("pickForm")}</option>
            {list.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </Field>
        {form && <FillIn key={`${form.id}-${form.version}`} form={form} about={about} onDone={() => setFilling("")} />}
      </div>

      {request && portalForms.length > 0 && (
        <div className="space-y-3 rounded-lg border p-3">
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t("askClient")} hint={t("askHint")}>
              <select className={selectClass} value={asking} onChange={(e) => setAsking(e.target.value ? Number(e.target.value) : "")}>
                <option value="">{t("pickForm")}</option>
                {portalForms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("due")}>
              <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="w-40" />
            </Field>
            <Button
              disabled={asking === ""}
              onClick={() =>
                void run(async () => {
                  await api.commands.request.call({ formId: Number(asking), about, ...(due ? { due } : {}) });
                  setAsking("");
                  setDue("");
                })
              }
            >
              {t("askClient")}
            </Button>
          </div>
          {(requests.data ?? []).length > 0 && (
            <div className="space-y-1">
              <p className="text-sm font-medium">{t("requests")}</p>
              <ul className="space-y-1 text-sm">
                {requests.data!.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2">
                    <span>{r.formName}</span>
                    <Badge variant={r.status === "open" ? "default" : "outline"}>{t(`status.${r.status}`)}</Badge>
                    <span className="text-muted-foreground">
                      {t("asked")} {formatDate(r.createdAt, language)}
                      {r.due && ` · ${t("due")} ${formatDate(r.due, language)}`}
                    </span>
                    {r.status === "open" && (
                      <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => void run(() => api.commands.cancelRequest.call({ id: r.id }))}>
                        {t("cancelRequest")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <Problem text={problem} />
    </section>
  );
}

/** The forms web module: the forms pages, a nav entry and `RecordForms`. */
export const formsWeb = mod.define({
  pages: { forms: FormsPage, form: FormPage },
  components: { RecordForms },
  nav: [{ label: (t) => t("nav"), to: formsContract.pages.forms, order: 40 }],
});
export default formsWeb;
