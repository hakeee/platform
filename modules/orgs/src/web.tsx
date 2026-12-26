/**
 * The orgs web part: the organizations page, one organization's page
 * (details, divisions, members), and `OrgSwitcher` for the app's header.
 * Install `orgsWeb` with the app's web modules. The switcher only reports the
 * choice; the app sends it with its requests (module-host's `orgs.resolve`):
 *
 * ```tsx
 * <mod.Component of={orgsContract.components.OrgSwitcher} current={orgId} onSwitch={setOrgId} />
 * ```
 *
 * Each member's attributes the app declares (`createOrgsServer({ attributes })`)
 * are shown and edited with their membership.
 */
import { formatDate, languages as languageInfo, pick } from "@hakeee/i18n";
import { useLanguage, useLanguageSettings } from "@hakeee/i18n/react";
import { Link, ModuleRpcError, PersonName, useCan, useMe, usePeople, usePersonName, webModule, type PageProps } from "@hakeee/module-host/web";
import { checkAnswers } from "@hakeee/module-kit/forms";
import { Alert, AlertDescription, Badge, Button, Checkbox, Field, FormFields, Input, type FormValues } from "@hakeee/ui";
import { useState, type ReactNode, type SubmitEvent } from "react";
import { orgsContract, type AttributeField, type Division, type Member, type Org, type OrgSwitcherProps } from "./contract.js";
import { orgsStrings } from "./strings.js";

export { orgsStrings } from "./strings.js";

const mod = webModule({ contract: orgsContract, strings: orgsStrings });
type T = ReturnType<typeof mod.useT>;

const today = () => new Date().toLocaleDateString("sv-SE");
const activeToday = (m: Pick<Member, "activeFrom" | "activeTo">) => (!m.activeFrom || m.activeFrom <= today()) && (!m.activeTo || m.activeTo >= today());

/** "Výcvik Praha" → "vycvik-praha": a suggestion for the address. */
export function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError) {
    if (error.status === 409) return t("error.taken");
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

function useRunner() {
  const t = mod.useT();
  const orgs = mod.useModule(orgsContract);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async <R,>(action: () => Promise<R>): Promise<R | undefined> => {
    setProblem(null);
    try {
      return await action();
    } catch (error) {
      setProblem(problemText(t, error));
      return undefined;
    } finally {
      await orgs.invalidateAll();
    }
  };
  return { run, problem };
}

const formLabels = (t: T) => ({ required: t("form.required"), choose: t("form.choose"), yes: t("form.yes"), no: t("form.no") });

/** An attribute's value as the member's row shows it: dates in the language, yes/no as words. */
function attributeText(t: T, field: AttributeField, value: Member["attributes"][string] | undefined, language: string): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "boolean") return value ? t("form.yes") : t("form.no");
  if (field.kind === "date" && typeof value === "string") return formatDate(value, language);
  return String(value);
}

const selectClass = "h-10 rounded-md border border-input bg-background px-3 text-sm";

// --- list -----------------------------------------------------------------------------

function OrgsPage() {
  const t = mod.useT();
  const orgs = mod.useModule(orgsContract);
  const [includeArchived, setIncludeArchived] = useState(false);
  const mine = orgs.queries.mine.useQuery({ includeArchived });
  const manage = useCan("orgs:manageAll");
  const mayCreate = useCan("orgs:create") && manage;

  return (
    <main className="space-y-6">
      <h1 className="text-2xl font-semibold">{t("title")}</h1>
      {mayCreate && <NewOrg />}
      <label className="flex items-center gap-2 text-sm">
        <Checkbox aria-label={t("showArchived")} checked={includeArchived} onCheckedChange={(v) => setIncludeArchived(v === true)} />
        {t("showArchived")}
      </label>
      {mine.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : mine.isError ? (
        <Problem>{problemText(t, mine.error)}</Problem>
      ) : mine.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {mine.data.map(({ org, membership }) => (
            <li key={org.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm" data-org={org.id}>
              <Link to={orgsContract.pages.detail} params={{ orgId: org.id }} className="font-medium hover:underline">
                {org.name}
              </Link>
              <span className="text-muted-foreground">{org.slug}</span>
              {org.archived && <Badge variant="outline">{t("archived")}</Badge>}
              {membership && <Badge variant="secondary">{t("member")}</Badge>}
              {org.divisions.length > 0 && (
                <span className="text-muted-foreground">{t.plural("divisionCount", org.divisions.filter((d) => !d.archived).length)}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

function NewOrg() {
  const t = mod.useT();
  const orgs = mod.useModule(orgsContract);
  const { run, problem } = useRunner();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState<string | null>(null);
  const shownSlug = slug ?? slugify(name);
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!name.trim() || !shownSlug) return;
    if (await run(() => orgs.commands.create.call({ name: name.trim(), slug: shownSlug }))) {
      setName("");
      setSlug(null);
    }
  };
  return (
    <form className="space-y-3 rounded-lg border p-4" aria-label={t("new")} onSubmit={(e) => void submit(e)}>
      <h2 className="font-semibold">{t("new")}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("name")}>
          <Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t("slug")} hint={t("hint.slug")}>
          <Input value={shownSlug} maxLength={40} onChange={(e) => setSlug(e.target.value)} />
        </Field>
      </div>
      <Problem>{problem}</Problem>
      <Button type="submit" disabled={!name.trim() || !shownSlug}>
        {t("create")}
      </Button>
    </form>
  );
}

// --- one org --------------------------------------------------------------------------

function OrgPage({ params }: PageProps<typeof orgsContract.pages.detail>) {
  const t = mod.useT();
  const orgs = mod.useModule(orgsContract);
  const org = orgs.queries.get.useQuery({ orgId: params.orgId });
  return (
    <main className="space-y-8">
      <Link to={orgsContract.pages.list} className="text-sm text-muted-foreground hover:underline">
        ← {t("back")}
      </Link>
      {org.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : org.isError ? (
        <Problem>{problemText(t, org.error)}</Problem>
      ) : (
        <>
          <header className="flex flex-wrap items-baseline gap-3">
            <h1 className="text-2xl font-semibold">{org.data.name}</h1>
            {org.data.archived && <Badge variant="outline">{t("archived")}</Badge>}
          </header>
          <Details org={org.data} />
          <Divisions org={org.data} />
          <Members org={org.data} />
        </>
      )}
    </main>
  );
}

function Details({ org }: { org: Org }) {
  const t = mod.useT();
  const orgs = mod.useModule(orgsContract);
  const manage = useCan("orgs:manageAll");
  const mayUpdate = useCan("orgs:update") && manage;
  const { run, problem } = useRunner();
  const [name, setName] = useState(org.name);
  const [slug, setSlug] = useState(org.slug);
  const [kind, setKind] = useState(org.kind);
  const [saved, setSaved] = useState(false);
  if (!mayUpdate) return null;
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setSaved(false);
    if (await run(() => orgs.commands.update.call({ orgId: org.id, name: name.trim(), slug, kind: kind.trim() || "org" }))) setSaved(true);
  };
  return (
    <section className="space-y-3" aria-label={t("details")}>
      <h2 className="text-lg font-semibold">{t("details")}</h2>
      <form className="space-y-3" onSubmit={(e) => void submit(e)} aria-label={t("details")}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("name")}>
            <Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t("slug")} hint={t("hint.slug")}>
            <Input value={slug} maxLength={40} onChange={(e) => setSlug(e.target.value)} />
          </Field>
          <Field label={t("kind")}>
            <Input value={kind} maxLength={40} onChange={(e) => setKind(e.target.value)} />
          </Field>
        </div>
        <Problem>{problem}</Problem>
        <div className="flex items-center gap-2">
          <Button type="submit" disabled={!name.trim()}>
            {t("save")}
          </Button>
          <Button type="button" variant="ghost" onClick={() => void run(() => orgs.commands.update.call({ orgId: org.id, archived: !org.archived }))}>
            {org.archived ? t("restore") : t("archive")}
          </Button>
          {saved && (
            <span role="status" className="text-sm text-muted-foreground">
              {t("saved")}
            </span>
          )}
        </div>
      </form>
    </section>
  );
}

/** Division names in the user's language, its fallbacks and whatever else the name has. */
function DivisionForm({
  division,
  onSave,
  onCancel,
}: {
  division?: Division;
  onSave: (name: Record<string, string>) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const t = mod.useT();
  const { language, fallbacks } = useLanguageSettings();
  const codes = [...new Set([language, ...fallbacks, ...Object.keys(division?.name ?? {})])];
  const [name, setName] = useState<Record<string, string>>({ ...division?.name });
  const filled = Object.fromEntries(Object.entries(name).filter(([, v]) => v.trim()));
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!Object.keys(filled).length) return;
    await onSave(filled);
    if (!division) setName({});
  };
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => void submit(e)} aria-label={division ? t("edit") : t("addDivision")}>
      {languageInfo(codes).map((info) => (
        <Field key={info.code} label={t("divisionName", { language: info.name })}>
          <Input value={name[info.code] ?? ""} maxLength={100} onChange={(e) => setName({ ...name, [info.code]: e.target.value })} className="h-9" />
        </Field>
      ))}
      <Button type="submit" size="sm" variant="secondary" disabled={!Object.keys(filled).length}>
        {division ? t("save") : t("addDivision")}
      </Button>
      {onCancel && (
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("cancel")}
        </Button>
      )}
    </form>
  );
}

function Divisions({ org }: { org: Org }) {
  const t = mod.useT();
  const { language, fallbacks } = useLanguageSettings();
  const orgs = mod.useModule(orgsContract);
  const manage = useCan("orgs:manageAll");
  const mayEdit = useCan("orgs:saveDivision") && manage;
  const { run, problem } = useRunner();
  const [editing, setEditing] = useState<number | null>(null);
  const members = orgs.queries.members.useQuery({ orgId: org.id }).data ?? [];
  const peopleIn = (divisionId: number) => members.filter((m) => m.divisionIds.includes(divisionId));
  return (
    <section className="space-y-3" aria-label={t("divisions")}>
      <h2 className="text-lg font-semibold">{t("divisions")}</h2>
      <p className="text-sm text-muted-foreground">{t("divisions.hint")}</p>
      {org.divisions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noDivisions")}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {org.divisions.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2 p-3 text-sm" data-division={d.id}>
              {editing === d.id ? (
                <DivisionForm
                  division={d}
                  onCancel={() => setEditing(null)}
                  onSave={(name) => run(() => orgs.commands.saveDivision.call({ orgId: org.id, id: d.id, name })).then((r) => r && setEditing(null))}
                />
              ) : (
                <>
                  <span className="font-medium">{pick(d.name, language, fallbacks)}</span>
                  {d.archived && <Badge variant="outline">{t("archived")}</Badge>}
                  <span className="text-muted-foreground" data-people>
                    {peopleIn(d.id).length === 0
                      ? t("noOneHere")
                      : peopleIn(d.id).map((m, i) => (
                          <span key={m.userId}>
                            {i > 0 && ", "}
                            <PersonName id={m.userId} you={t("you")} />
                          </span>
                        ))}
                  </span>
                  {mayEdit && (
                    <span className="ml-auto flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(d.id)}>
                        {t("edit")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void run(() => orgs.commands.saveDivision.call({ orgId: org.id, id: d.id, name: d.name, archived: !d.archived }))}
                      >
                        {d.archived ? t("restore") : t("archive")}
                      </Button>
                    </span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <Problem>{problem}</Problem>
      {mayEdit && <DivisionForm onSave={(name) => run(() => orgs.commands.saveDivision.call({ orgId: org.id, name }))} />}
    </section>
  );
}

function Members({ org }: { org: Org }) {
  const t = mod.useT();
  const orgs = mod.useModule(orgsContract);
  const members = orgs.queries.members.useQuery({ orgId: org.id });
  const language = useLanguage();
  const fields = orgs.queries.attributeFields.useQuery({ language }).data ?? [];
  const people = usePeople();
  const manage = useCan("orgs:manageAll");
  const mayEdit = useCan("orgs:saveMember") && manage;
  const mayRemove = useCan("orgs:removeMember") && manage;
  const { run, problem } = useRunner();
  const [adding, setAdding] = useState("");
  const list = members.data ?? [];
  const candidates = (people ?? []).filter((p) => !list.some((m) => m.userId === p.id));

  return (
    <section className="space-y-3" aria-label={t("members")}>
      <h2 className="text-lg font-semibold">{t("members")}</h2>
      {members.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noMembers")}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {list.map((m) => (
            <MemberItem key={m.id} org={org} member={m} fields={fields} mayEdit={mayEdit} mayRemove={mayRemove} run={run} />
          ))}
        </ul>
      )}
      <Problem>{problem}</Problem>
      {mayEdit && candidates.length > 0 && (
        <form
          className="flex flex-wrap items-end gap-2"
          aria-label={t("addMember")}
          onSubmit={(e) => {
            e.preventDefault();
            if (adding) void run(() => orgs.commands.saveMember.call({ orgId: org.id, userId: Number(adding) })).then(() => setAdding(""));
          }}
        >
          <Field label={t("person")}>
            <select className={selectClass} value={adding} onChange={(e) => setAdding(e.target.value)}>
              <option value="">{t("choosePerson")}</option>
              {candidates.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <Button type="submit" variant="secondary" disabled={!adding}>
            {t("addMember")}
          </Button>
        </form>
      )}
    </section>
  );
}

function MemberItem({
  org,
  member,
  fields,
  mayEdit,
  mayRemove,
  run,
}: {
  org: Org;
  member: Member;
  fields: readonly AttributeField[];
  mayEdit: boolean;
  mayRemove: boolean;
  run: ReturnType<typeof useRunner>["run"];
}) {
  const t = mod.useT();
  const language = useLanguage();
  const { fallbacks } = useLanguageSettings();
  const orgs = mod.useModule(orgsContract);
  const me = useMe();
  const name = usePersonName(member.userId);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [divisionIds, setDivisionIds] = useState(member.divisionIds);
  const [from, setFrom] = useState(member.activeFrom ?? "");
  const [to, setTo] = useState(member.activeTo ?? "");
  const [values, setValues] = useState<FormValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const startEditing = () => {
    setValues(Object.fromEntries(Object.entries(member.attributes).filter((e): e is [string, string | number | boolean] => e[1] !== null)));
    setErrors({});
    setEditing(true);
  };
  const divisionNames = member.divisionIds
    .map((id) => org.divisions.find((d) => d.id === id))
    .filter((d): d is Division => !!d)
    .map((d) => pick(d.name, language, fallbacks));
  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    let attributes: Member["attributes"] | undefined;
    if (fields.length) {
      const checked = checkAnswers(fields, values);
      setErrors(Object.fromEntries(checked.problems.map((p) => [p.key, p.problem === "required" ? t("form.missing") : t("form.invalid")])));
      if (checked.problems.length) return;
      // The app's other attributes stay; the declared ones are as the form has them (emptied ones go).
      const declared = new Set(fields.map((f) => f.key));
      attributes = { ...Object.fromEntries(Object.entries(member.attributes).filter(([k]) => !declared.has(k))), ...(checked.answers as Member["attributes"]) };
    }
    const saved = await run(() =>
      orgs.commands.saveMember.call({
        orgId: org.id,
        userId: member.userId,
        divisionIds,
        activeFrom: from || null,
        activeTo: to || null,
        ...(attributes ? { attributes } : {}),
      }),
    );
    if (saved) setEditing(false);
  };

  return (
    <li className="space-y-2 p-3 text-sm" data-member={member.userId}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <PersonName id={member.userId} you={t("you")} className="font-medium" />
        <span className="text-muted-foreground">{divisionNames.length ? t("worksIn", { divisions: divisionNames.join(", ") }) : t("wholeOrg")}</span>
        {member.activeFrom && <span className="text-muted-foreground">{t("since", { date: formatDate(member.activeFrom, language) })}</span>}
        {member.activeTo && <span className="text-muted-foreground">{t("until", { date: formatDate(member.activeTo, language) })}</span>}
        {!activeToday(member) && <Badge variant="outline">{t("inactive")}</Badge>}
        {fields.map((f) => {
          const shown = attributeText(t, f, member.attributes[f.key], language);
          return shown ? (
            <span key={f.key} className="text-muted-foreground" data-attribute={f.key}>
              {f.label}: <span className="text-foreground">{shown}</span>
            </span>
          ) : null;
        })}
        <span className="ml-auto flex items-center gap-1">
          {confirming ? (
            <>
              <span>{t("confirmRemove", { name: member.userId === me ? t("you") : (name ?? `#${member.userId}`), org: org.name })}</span>
              <Button size="sm" variant="destructive" onClick={() => void run(() => orgs.commands.removeMember.call({ orgId: org.id, userId: member.userId }))}>
                {t("confirmYes")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                {t("cancel")}
              </Button>
            </>
          ) : (
            <>
              {mayEdit && !editing && (
                <Button size="sm" variant="ghost" onClick={startEditing}>
                  {t("edit")}
                </Button>
              )}
              {mayRemove && (
                <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
                  {t("remove")}
                </Button>
              )}
            </>
          )}
        </span>
      </div>
      {editing && (
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void save(e)} aria-label={t("edit")}>
          {org.divisions
            .filter((d) => !d.archived || member.divisionIds.includes(d.id))
            .map((d) => {
              const label = pick(d.name, language, fallbacks);
              return (
                <label key={d.id} className="flex items-center gap-2">
                  <Checkbox
                    aria-label={label}
                    checked={divisionIds.includes(d.id)}
                    onCheckedChange={(v) => setDivisionIds(v === true ? [...divisionIds, d.id] : divisionIds.filter((x) => x !== d.id))}
                  />
                  {label}
                </label>
              );
            })}
          <Field label={t("from")}>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9" />
          </Field>
          <Field label={t("to")}>
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9" />
          </Field>
          {fields.length > 0 && (
            <FormFields fields={fields} values={values} onChange={setValues} errors={errors} labels={formLabels(t)} className="w-full max-w-md" />
          )}
          <Button type="submit" size="sm">
            {t("save")}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
            {t("cancel")}
          </Button>
        </form>
      )}
    </li>
  );
}

// --- switcher -------------------------------------------------------------------------

/**
 * The orgs the caller is a member of, as a picker; nothing for people in one
 * org or none. Managers see every org on the orgs page, but act only in their
 * own (as module-host's `orgs.resolve` checks).
 */
export function OrgSwitcher({ current, onSwitch }: OrgSwitcherProps) {
  const t = mod.useT();
  const orgs = mod.useModule(orgsContract);
  const mine = orgs.queries.mine.useQuery({});
  const list = (mine.data ?? []).filter((m) => m.membership !== null);
  if (list.length < 2) return null;
  return (
    <select aria-label={t("switchOrg")} className={selectClass} value={current ?? ""} onChange={(e) => onSwitch(Number(e.target.value))}>
      {current === undefined && <option value="" />}
      {list.map(({ org }) => (
        <option key={org.id} value={org.id}>
          {org.name}
        </option>
      ))}
    </select>
  );
}

/** The orgs web module: the pages, a nav entry and `OrgSwitcher`. */
export const orgsWeb = mod.define({
  pages: { list: OrgsPage, detail: OrgPage },
  components: { OrgSwitcher },
  nav: [{ label: (t) => t("nav"), to: orgsContract.pages.list, activeOn: [orgsContract.pages.detail], order: 95 }],
});
export default orgsWeb;
