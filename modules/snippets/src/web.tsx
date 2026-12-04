/**
 * The snippets web part: the library page, and `SnippetPicker` for other
 * modules' editors. Install `snippetsWeb` with the app's web modules; others
 * show the picker through the contract:
 *
 * ```tsx
 * <mod.Component of={snippetsContract.components.SnippetPicker} tag="topic" onInsert={(text) => setBody((b) => b + text)} />
 * ```
 *
 * Snippets are edited in the user's language, its fallbacks
 * (`<LanguageProvider fallbacks>`, usually the app's other languages) and any
 * language the snippet already has.
 */
import { languages as languageInfo, pick, untranslated } from "@hakeee/i18n";
import { useLanguageSettings } from "@hakeee/i18n/react";
import { ModuleRpcError, useCan, webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Badge, Button, Checkbox, Field, Input, Textarea } from "@hakeee/ui";
import { useMemo, useState, type ReactNode, type SubmitEvent } from "react";
import { snippetsContract, type Snippet, type SnippetPickerProps } from "./contract.js";
import { snippetsStrings } from "./strings.js";

export { snippetsStrings } from "./strings.js";

const mod = webModule({ contract: snippetsContract, strings: snippetsStrings });
type T = ReturnType<typeof mod.useT>;
type Text = Record<string, string>;

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError) {
    if (error.status === 403) return t("error.forbidden");
    if (error.status === 404) return t("error.notFound");
    if (error.status === 400) return t("error.invalid");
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

/** The user's language, its fallbacks, then whatever else the texts have. */
function useEditLanguages(...texts: Text[]): string[] {
  const { language, fallbacks } = useLanguageSettings();
  return [...new Set([language, ...fallbacks, ...texts.flatMap((t) => Object.keys(t))])];
}

/** Drops empty languages, so a cleared translation is gone rather than blank. */
const filled = (text: Text): Text => Object.fromEntries(Object.entries(text).filter(([, v]) => v.trim()));

// --- library --------------------------------------------------------------------------

function LibraryPage() {
  const t = mod.useT();
  const snippets = mod.useModule(snippetsContract);
  const manageShared = useCan("snippets:manageShared");
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [editing, setEditing] = useState<Snippet | "new" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const list = snippets.queries.list.useQuery({ includeArchived });

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      return true;
    } catch (error) {
      setProblem(problemText(t, error));
      return false;
    } finally {
      await snippets.queries.list.invalidate();
    }
  };

  const all = list.data ?? [];
  const tags = [...new Set(all.flatMap((s) => s.tags))].sort((a, b) => a.localeCompare(b));
  const shown = all.filter((s) => (!tag || s.tags.includes(tag)) && (!search.trim() || matches(s, search)));
  const groups = [
    { key: "own", title: t("own"), hint: null, items: shown.filter((s) => !s.shared) },
    { key: "shared", title: t("shared"), hint: t("sharedHint"), items: shown.filter((s) => s.shared) },
  ];

  return (
    <main className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
      </header>

      <div className="flex flex-wrap items-center gap-3">
        <Input aria-label={t("search")} placeholder={t("search")} value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-xs" />
        <label className="flex items-center gap-2 text-sm">
          <Checkbox aria-label={t("showArchived")} checked={includeArchived} onCheckedChange={(v) => setIncludeArchived(v === true)} />
          {t("showArchived")}
        </label>
        <Button className="ml-auto" onClick={() => setEditing("new")} disabled={editing === "new"}>
          {t("new")}
        </Button>
      </div>

      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1" role="group" aria-label={t("tagFilter")}>
          {[null, ...tags].map((value) => (
            <Button key={value ?? ""} size="sm" variant={tag === value ? "default" : "secondary"} aria-pressed={tag === value} onClick={() => setTag(value)}>
              {value ?? t("allTags")}
            </Button>
          ))}
        </div>
      )}

      <Problem>{problem}</Problem>

      {editing === "new" && <SnippetForm canShare={manageShared} onCancel={() => setEditing(null)} onSave={(input) => run(() => snippets.commands.create.call(input)).then((ok) => ok && setEditing(null))} />}

      {list.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : list.isError ? (
        <Problem>{problemText(t, list.error)}</Problem>
      ) : all.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noMatch")}</p>
      ) : (
        groups
          .filter((g) => g.items.length > 0)
          .map((g) => (
            <section key={g.key} className="space-y-2" aria-label={g.title}>
              <header className="flex items-baseline gap-2">
                <h2 className="text-lg font-semibold">{g.title}</h2>
                <span className="text-sm text-muted-foreground">{t.plural("count", g.items.length)}</span>
              </header>
              {g.hint && <p className="text-sm text-muted-foreground">{g.hint}</p>}
              <ul className="divide-y rounded-lg border">
                {g.items.map((s) =>
                  editing !== "new" && editing?.id === s.id ? (
                    <li key={s.id} className="p-3" data-snippet={s.id}>
                      <SnippetForm
                        snippet={s}
                        canShare={false}
                        onCancel={() => setEditing(null)}
                        onSave={({ title, body, tags }) => run(() => snippets.commands.update.call({ id: s.id, title, body, tags })).then((ok) => ok && setEditing(null))}
                      />
                    </li>
                  ) : (
                    <SnippetItem
                      key={s.id}
                      snippet={s}
                      mayWrite={!s.shared || manageShared}
                      mayMove={manageShared}
                      onEdit={() => setEditing(s)}
                      onArchive={() => void run(() => snippets.commands.setArchived.call({ id: s.id, archived: !s.archived }))}
                      onMove={() => void run(() => snippets.commands.move.call({ id: s.id, shared: !s.shared }))}
                    />
                  ),
                )}
              </ul>
            </section>
          ))
      )}
    </main>
  );
}

function matches(s: Snippet, search: string) {
  const q = search.trim().toLowerCase();
  return [...Object.values(s.title), ...Object.values(s.body), ...s.tags].some((v) => v.toLowerCase().includes(q));
}

function SnippetItem({ snippet, mayWrite, mayMove, onEdit, onArchive, onMove }: { snippet: Snippet; mayWrite: boolean; mayMove: boolean; onEdit: () => void; onArchive: () => void; onMove: () => void }) {
  const t = mod.useT();
  const { language, fallbacks } = useLanguageSettings();
  const wanted = [language, ...fallbacks];
  const missing = [...new Set([...untranslated(snippet.title, wanted), ...untranslated(snippet.body, wanted)])];
  return (
    <li className="space-y-1 p-3" data-snippet={snippet.id}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{pick(snippet.title, language, fallbacks)}</span>
        {snippet.archived && <Badge variant="outline">{t("archived")}</Badge>}
        {snippet.tags.map((tag) => (
          <Badge key={tag} variant="secondary">
            {tag}
          </Badge>
        ))}
        <span className="ml-auto flex flex-wrap gap-1">
          {mayWrite && (
            <>
              <Button size="sm" variant="ghost" onClick={onEdit}>
                {t("edit")}
              </Button>
              <Button size="sm" variant="ghost" onClick={onArchive}>
                {snippet.archived ? t("restore") : t("archive")}
              </Button>
            </>
          )}
          {mayMove && (
            <Button size="sm" variant="ghost" onClick={onMove}>
              {snippet.shared ? t("toOwn") : t("toShared")}
            </Button>
          )}
        </span>
      </div>
      <p className="whitespace-pre-line text-sm text-muted-foreground">{pick(snippet.body, language, fallbacks)}</p>
      {missing.length > 0 && <p className="text-xs text-muted-foreground">{t("missing", { languages: languageInfo(missing).map((l) => l.name).join(", ") })}</p>}
    </li>
  );
}

interface SnippetInput {
  title: Text;
  body: Text;
  tags: string[];
  shared?: boolean;
}

function SnippetForm({ snippet, canShare, onSave, onCancel }: { snippet?: Snippet; canShare: boolean; onSave: (input: SnippetInput) => Promise<unknown>; onCancel: () => void }) {
  const t = mod.useT();
  const [title, setTitle] = useState<Text>({ ...snippet?.title });
  const [body, setBody] = useState<Text>({ ...snippet?.body });
  const [tags, setTags] = useState((snippet?.tags ?? []).join(", "));
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const editLanguages = useEditLanguages(snippet?.title ?? {}, snippet?.body ?? {});
  const infos = useMemo(() => languageInfo(editLanguages), [editLanguages]);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const input = { title: filled(title), body: filled(body), tags: [...new Set(tags.split(",").map((s) => s.trim()).filter(Boolean))] };
    if (!Object.keys(input.title).length || !Object.keys(input.body).length) return setInvalid(true);
    setInvalid(false);
    setBusy(true);
    await onSave(canShare && shared ? { ...input, shared } : input);
    setBusy(false);
  };

  return (
    <form className="space-y-3" onSubmit={(e) => void submit(e)} aria-label={snippet ? t("edit") : t("new")}>
      {infos.map((info) => (
        <div key={info.code} className="grid gap-3 sm:grid-cols-[1fr_2fr]">
          <Field label={t("field.title", { language: info.name })}>
            <Input value={title[info.code] ?? ""} maxLength={200} onChange={(e) => setTitle({ ...title, [info.code]: e.target.value })} />
          </Field>
          <Field label={t("field.body", { language: info.name })}>
            <Textarea rows={3} value={body[info.code] ?? ""} maxLength={10_000} onChange={(e) => setBody({ ...body, [info.code]: e.target.value })} />
          </Field>
        </div>
      ))}
      <Field label={t("field.tags")} hint={t("hint.tags")}>
        <Input value={tags} onChange={(e) => setTags(e.target.value)} />
      </Field>
      {canShare && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox aria-label={t("field.shared")} checked={shared} onCheckedChange={(v) => setShared(v === true)} />
          {t("field.shared")}
        </label>
      )}
      {invalid && <Problem>{t("needsText")}</Problem>}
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

// --- picker ---------------------------------------------------------------------------

/** A button that opens a searchable list of snippets; choosing one inserts its text. */
export function SnippetPicker({ onInsert, tag, label }: SnippetPickerProps) {
  const t = mod.useT();
  const { language, fallbacks } = useLanguageSettings();
  const snippets = mod.useModule(snippetsContract);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const list = snippets.queries.list.useQuery({ ...(tag ? { tag } : {}) }, { enabled: open });
  const shown = (list.data ?? []).filter((s) => !search.trim() || matches(s, search));

  if (!open)
    return (
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
        {label ?? t("insert")}
      </Button>
    );
  return (
    <div className="space-y-2 rounded-lg border p-3" role="group" aria-label={label ?? t("insert")}>
      <div className="flex gap-2">
        <Input aria-label={t("search")} placeholder={t("search")} value={search} autoFocus onChange={(e) => setSearch(e.target.value)} className="h-9" />
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          {t("close")}
        </Button>
      </div>
      {list.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : list.isError ? (
        <Problem>{problemText(t, list.error)}</Problem>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{list.data.length ? t("noMatch") : t("empty")}</p>
      ) : (
        <ul className="max-h-64 space-y-1 overflow-y-auto">
          {shown.map((s) => {
            const title = pick(s.title, language, fallbacks);
            return (
              <li key={s.id}>
                <button
                  type="button"
                  className="w-full rounded-md px-2 py-1 text-left text-sm hover:bg-muted"
                  aria-label={t("insertThis", { title })}
                  onClick={() => {
                    onInsert(pick(s.body, language, fallbacks), s);
                    setOpen(false);
                  }}
                >
                  <span className="font-medium">{title}</span>
                  <span className="line-clamp-1 text-muted-foreground">{pick(s.body, language, fallbacks)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The snippets web module: the library page, a nav entry and `SnippetPicker`. */
export const snippetsWeb = mod.define({
  pages: { library: LibraryPage },
  components: { SnippetPicker },
  nav: [{ label: (t) => t("nav"), to: snippetsContract.pages.library, order: 60 }],
});
export default snippetsWeb;
