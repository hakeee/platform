/**
 * The collections web part: the list of the person's collections (and making one), a collection's page
 * (add, see and remove entries, change the fields), and `QuickAdd`, one collection's form for anywhere else.
 */
import { formatDate } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { Link, useNavigate, useVaultUnlocked, webModule, type PageProps } from "@hakeee/module-host/web";
import { answerText, checkAnswers, type FormField } from "@hakeee/module-kit/forms";
import { Button, Card, CardContent, FormFields, FormFieldsEditor, Input, fieldsComplete, useConfirm, type FormFieldSpec, type FormValues } from "@hakeee/ui";
import { useId, useState } from "react";
import { collectionsContract, type Collection, type QuickAddProps } from "./contract.js";
import { collectionsStrings } from "./strings.js";

export { collectionsStrings } from "./strings.js";

const mod = webModule({ contract: collectionsContract, strings: collectionsStrings });

function ListPage() {
  const t = mod.useT();
  const api = mod.useModule(collectionsContract);
  const list = api.queries.list.useQuery({});
  const items = list.data ?? [];
  return (
    <div className="mx-auto max-w-2xl space-y-6 p-4">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
      </header>
      {list.isSuccess && !items.length ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="space-y-2">
          {items.map((c) => (
            <li key={c.id} className="flex items-baseline justify-between rounded-md border bg-card px-3 py-2">
              <Link to={collectionsContract.pages.detail} params={{ id: c.id }} className="font-medium hover:underline">
                {c.name}
              </Link>
              <span className="text-sm text-muted-foreground">{t.plural("entries", c.entries)}</span>
            </li>
          ))}
        </ul>
      )}
      <NewCollection />
    </div>
  );
}

function NewCollection() {
  const t = mod.useT();
  const id = useId();
  const api = mod.useModule(collectionsContract);
  const go = useNavigate();
  const [name, setName] = useState("");
  const [fields, setFields] = useState<FormFieldSpec[]>([]);
  const create = api.commands.create.useMutation({
    onSuccess: (c: Collection) => {
      void api.queries.list.invalidate();
      go(collectionsContract.pages.detail, { id: c.id });
    },
  });
  const ready = name.trim() && fields.length > 0 && fieldsComplete(fields);
  return (
    <Card>
      <CardContent className="space-y-3 pt-6">
        <h2 className="font-medium">{t("newTitle")}</h2>
        <div className="space-y-1">
          <label htmlFor={id} className="text-sm font-medium">
            {t("name")}
          </label>
          <Input id={id} value={name} placeholder={t("namePlaceholder")} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium">{t("fields")}</p>
          <FormFieldsEditor fields={fields} onChange={setFields} keyPrefix="f" />
        </div>
        <Button disabled={!ready || create.isPending} onClick={() => create.mutate({ name: name.trim(), fields: fields as FormField[] })}>
          {t("create")}
        </Button>
        {create.isError && (
          <p role="alert" className="text-sm text-destructive">
            {t("error.other")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** One collection's form: add an entry. */
export function QuickAdd({ collectionId, onAdded }: QuickAddProps) {
  const t = mod.useT();
  const api = mod.useModule(collectionsContract);
  const unlocked = useVaultUnlocked();
  const collection = api.queries.get.useQuery({ id: collectionId }).data;
  const [values, setValues] = useState<FormValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const add = api.commands.add.useMutation({
    onSuccess: () => {
      setValues({});
      setDone(true);
      onAdded?.();
      void Promise.all([api.queries.entries.invalidate(), api.queries.get.invalidate(), api.queries.list.invalidate()]);
    },
  });
  if (!collection) return null;
  if (!unlocked) return <p className="text-sm text-muted-foreground">{t("locked")}</p>;
  const submit = () => {
    setDone(false);
    const { problems } = checkAnswers(collection.fields, values);
    setErrors(Object.fromEntries(problems.map((p) => [p.key, p.problem === "required" ? t("required") : t("error.check")])));
    if (!problems.length) add.mutate({ collectionId, values });
  };
  return (
    <form
      className="space-y-3"
      aria-label={collection.name}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <FormFields fields={collection.fields} values={values} onChange={setValues} errors={errors} labels={{ yes: t("yes"), no: t("no") }} />
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={add.isPending}>
          {t("add")}
        </Button>
        {done && (
          <span role="status" className="text-sm text-muted-foreground">
            {t("added")}
          </span>
        )}
      </div>
      {add.isError && (
        <p role="alert" className="text-sm text-destructive">
          {t("error.other")}
        </p>
      )}
    </form>
  );
}

function DetailPage({ params }: PageProps<typeof collectionsContract.pages.detail>) {
  const t = mod.useT();
  const language = useLanguage();
  const confirm = useConfirm();
  const go = useNavigate();
  const api = mod.useModule(collectionsContract);
  const unlocked = useVaultUnlocked();
  const collection = api.queries.get.useQuery({ id: params.id });
  const entries = api.queries.entries.useQuery({ collectionId: params.id }, { enabled: unlocked });
  const [editing, setEditing] = useState<FormFieldSpec[] | null>(null);
  const refresh = () => api.invalidateAll();
  const update = api.commands.update.useMutation({ onSuccess: () => setEditing(null), onSettled: refresh });
  const remove = api.commands.remove.useMutation({ onSuccess: () => go(collectionsContract.pages.list), onSettled: refresh });
  const removeEntry = api.commands.removeEntry.useMutation({ onSettled: refresh });
  const c = collection.data;
  if (!c) return collection.isError ? <p className="p-4 text-sm text-muted-foreground">{t("error.other")}</p> : null;
  const shown = c.fields.filter((f) => f.kind !== "info");
  const yesNo = { yes: t("yes"), no: t("no") };

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4">
      <header className="space-y-1">
        <Link to={collectionsContract.pages.list} className="text-sm text-muted-foreground hover:underline">
          {t("back")}
        </Link>
        <h1 className="text-xl font-semibold">{c.name}</h1>
        <p className="text-sm text-muted-foreground">{t.plural("entries", c.entries)}</p>
      </header>

      <Card>
        <CardContent className="pt-6">
          <QuickAdd collectionId={c.id} />
        </CardContent>
      </Card>

      {unlocked &&
        (entries.isSuccess && !entries.data.length ? (
          <p className="text-sm text-muted-foreground">{t("noEntries")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  {shown.map((f) => (
                    <th key={f.key} className="px-2 py-1 font-medium">
                      {f.label}
                    </th>
                  ))}
                  <th className="px-2 py-1 font-medium">{t("added_at")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(entries.data ?? []).map((e) => (
                  <tr key={e.id} className="border-b last:border-0">
                    {shown.map((f) => (
                      <td key={f.key} className="px-2 py-1 align-top">
                        {answerText(f, e.values[f.key], yesNo)}
                      </td>
                    ))}
                    <td className="px-2 py-1 align-top text-muted-foreground">{formatDate(e.createdAt.slice(0, 10), language, "short")}</td>
                    <td className="px-2 py-1 text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={removeEntry.isPending}
                        onClick={async () => {
                          if (await confirm({ title: t("confirmRemoveEntry"), confirmLabel: t("remove"), destructive: true })) removeEntry.mutate({ id: e.id });
                        }}
                      >
                        {t("remove")}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}

      <section className="space-y-3 border-t pt-4">
        {editing ? (
          <>
            <FormFieldsEditor fields={editing} onChange={setEditing} keyPrefix="f" />
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={!editing.length || !fieldsComplete(editing) || update.isPending}
                onClick={() => update.mutate({ id: c.id, fields: editing as FormField[] })}
              >
                {t("saveFields")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                {t("cancel")}
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => setEditing(c.fields as FormFieldSpec[])}>
              {t("editFields")}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={remove.isPending}
              onClick={async () => {
                if (await confirm({ title: t("confirmRemove"), confirmLabel: t("remove"), destructive: true })) remove.mutate({ id: c.id });
              }}
            >
              {t("removeCollection")}
            </Button>
          </div>
        )}
        {(update.isError || remove.isError || removeEntry.isError) && (
          <p role="alert" className="text-sm text-destructive">
            {t("error.other")}
          </p>
        )}
      </section>
    </div>
  );
}

/** The collections web module: the list and collection pages, their nav entry, `QuickAdd`. */
export const collectionsWeb = mod.define({
  pages: { list: ListPage, detail: DetailPage },
  nav: [{ label: (t) => t("nav"), to: collectionsContract.pages.list, activeOn: [collectionsContract.pages.detail], order: 40 }],
  components: { QuickAdd },
});
export default collectionsWeb;
