/**
 * The notes web part: `NotesPanel`, shown by other modules' pages for one of
 * their records. Install it with the app's other web modules; pages use it
 * through the contract, never by importing this file:
 *
 * ```tsx
 * const mod = webModule({ contract: clientsContract, requires: [notesContract] });
 * <mod.Component of={notesContract.components.NotesPanel} target={`client:${id}`} visibilities={["staff", "client", "private"]} />
 * ```
 */
import { formatDateTime } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, PersonName, useCan, useMe, useVaultUnlocked, webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Badge, Button, SegmentedControl, Textarea } from "@hakeee/ui";
import { useState, type SubmitEvent } from "react";
import { notesContract, type Note, type NotesPanelProps, type Visibility } from "./contract.js";
import { notesStrings } from "./strings.js";

export { notesStrings } from "./strings.js";

const mod = webModule({ contract: notesContract, strings: notesStrings });
type T = ReturnType<typeof mod.useT>;

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError && error.status === 403) return t("error.forbidden");
  if (error instanceof ModuleRpcError && error.status === 404) return t("error.notFound");
  return t("error.other");
}

/** Lists, writes and edits the notes on one record. */
export function NotesPanel({ target, visibilities = ["staff", "private"], title }: NotesPanelProps) {
  const t = mod.useT();
  const notes = mod.useModule(notesContract);
  const unlocked = useVaultUnlocked();
  const list = notes.queries.list.useQuery({ target });
  const ownPrivate = (list.data ?? []).filter((n) => n.visibility === "private").map((n) => n.id);
  const texts = notes.queries.privateTexts.useQuery({ ids: ownPrivate }, { enabled: unlocked && ownPrivate.length > 0 });
  const privateText = new Map((texts.data ?? []).map((p) => [p.id, p.text]));
  const [problem, setProblem] = useState<string | null>(null);

  const refresh = async () => {
    setProblem(null);
    await Promise.all([notes.queries.list.invalidate({ target }), notes.queries.summaries.invalidate(), notes.queries.privateTexts.invalidate()]);
  };
  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      await refresh();
      return true;
    } catch (error) {
      setProblem(problemText(t, error));
      return false;
    }
  };

  const items = list.data ?? [];
  return (
    <section className="space-y-4" aria-label={title ?? t("title")}>
      <header className="flex items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{title ?? t("title")}</h2>
        {items.length > 0 && <span className="text-sm text-muted-foreground">{t.plural("count", items.length)}</span>}
      </header>

      <NewNote target={target} visibilities={visibilities} run={run} />

      {problem && (
        <Alert variant="destructive">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}

      {list.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : list.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{problemText(t, list.error)}</AlertDescription>
        </Alert>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="space-y-3">
          {items.map((note) => (
            <NoteItem key={note.id} note={note} text={note.visibility === "private" ? (privateText.get(note.id) ?? null) : note.text} run={run} />
          ))}
        </ul>
      )}
    </section>
  );
}

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

function NewNote({ target, visibilities, run }: { target: string; visibilities: readonly Visibility[]; run: Run }) {
  const t = mod.useT();
  const notes = mod.useModule(notesContract);
  const unlocked = useVaultUnlocked();
  const [visibility, setVisibility] = useState<Visibility>(visibilities[0] ?? "staff");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  if (visibilities.length === 0) return null;

  const blocked = visibility === "private" && !unlocked;
  const save = async (status?: "draft" | "final") => {
    if (!text.trim() || blocked) return;
    setBusy(true);
    const ok = await run(() =>
      visibility === "private"
        ? notes.commands.addPrivate.call({ target, text })
        : notes.commands.add.call({ target, visibility, text, ...(status ? { status } : {}) }),
    );
    setBusy(false);
    if (ok) setText("");
  };
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    void save(visibility === "client" ? "final" : undefined);
  };

  return (
    <form className="space-y-2" onSubmit={submit}>
      {visibilities.length > 1 && (
        <SegmentedControl
          aria-label={t("kind")}
          options={visibilities.map((v) => ({ value: v, label: t(`visibility.${v}`) }))}
          value={visibility}
          onValueChange={setVisibility}
        />
      )}
      <p className="text-xs text-muted-foreground">{blocked ? t("unlockToWrite") : t(`hint.${visibility}`)}</p>
      <Textarea
        aria-label={t("placeholder")}
        placeholder={t("placeholder")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        disabled={blocked}
      />
      <div className="flex gap-2">
        {visibility === "client" ? (
          <>
            <Button type="button" variant="secondary" size="sm" disabled={busy || !text.trim()} onClick={() => void save("draft")}>
              {t("saveDraft")}
            </Button>
            <Button type="submit" size="sm" disabled={busy || !text.trim()}>
              {t("saveFinal")}
            </Button>
          </>
        ) : (
          <Button type="submit" size="sm" disabled={busy || blocked || !text.trim()}>
            {t("add")}
          </Button>
        )}
      </div>
    </form>
  );
}

function NoteItem({ note, text, run }: { note: Note; text: string | null; run: Run }) {
  const t = mod.useT();
  const language = useLanguage();
  const notes = mod.useModule(notesContract);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const when = (iso: string) => formatDateTime(iso, language, timeZone());
  const isPrivate = note.visibility === "private";
  const readable = text !== null;
  const me = useMe();
  const manager = useCan("notes:manageAll");
  // Without a current user from the app, offer everything and let the server decide.
  const mayChange = me === undefined || note.authorId === me || (manager && !isPrivate);

  const saveEdit = async () => {
    if (editing === null || !editing.trim()) return;
    const ok = await run(() =>
      isPrivate ? notes.commands.setPrivateText.call({ id: note.id, text: editing }) : notes.commands.update.call({ id: note.id, text: editing }),
    );
    if (ok) setEditing(null);
  };

  return (
    <li className="space-y-2 rounded-lg border p-3" data-note={note.id}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant={isPrivate ? "outline" : note.visibility === "client" ? "default" : "secondary"}>{t(`visibility.${note.visibility}`)}</Badge>
        {note.status === "draft" && <Badge variant="outline">{t("draft")}</Badge>}
        {note.sentAt && <span>{t("sent", { date: when(note.sentAt) })}</span>}
        {note.visibility === "client" && !note.authorShown && <span>{t("authorHidden")}</span>}
        {note.authorId === null ? <span>{t("formerUser")}</span> : <PersonName id={note.authorId} you={t("you")} className="font-medium text-foreground" />}
        <time dateTime={note.createdAt}>{when(note.createdAt)}</time>
        {note.updatedAt !== note.createdAt && <span>· {t("edited", { date: when(note.updatedAt) })}</span>}
      </div>

      {editing !== null ? (
        <div className="space-y-2">
          <Textarea aria-label={t("edit")} value={editing} onChange={(e) => setEditing(e.target.value)} rows={3} />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void saveEdit()} disabled={!editing.trim()}>
              {t("save")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
              {t("cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <p className={readable ? "whitespace-pre-wrap text-sm" : "text-sm italic text-muted-foreground"}>{readable ? text : t("locked")}</p>
      )}

      {editing === null && mayChange && (
        <div className="flex flex-wrap gap-2">
          {confirming ? (
            <>
              <span className="self-center text-sm">{t("confirmRemove")}</span>
              <Button size="sm" variant="destructive" onClick={() => void run(() => notes.commands.remove.call({ id: note.id }))}>
                {t("confirmYes")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                {t("cancel")}
              </Button>
            </>
          ) : (
            <>
              {readable && (
                <Button size="sm" variant="ghost" onClick={() => setEditing(text)}>
                  {t("edit")}
                </Button>
              )}
              {note.status === "draft" && (
                <Button size="sm" variant="ghost" onClick={() => void run(() => notes.commands.update.call({ id: note.id, status: "final" }))}>
                  {t("markFinal")}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
                {t("remove")}
              </Button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

/** The notes web module: install it in `createWebHost({ modules })` so `notesContract.components.NotesPanel` renders. */
export const notesWeb = mod.define({ components: { NotesPanel } });
export default notesWeb;
