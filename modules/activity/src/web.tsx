/**
 * The activity web part: `Comments` (a record's discussion with replies and
 * @mentions) and `ActivityFeed` (its history: comments and what the modules
 * did). Others show them through the contract:
 *
 * ```tsx
 * <mod.Component of={activityContract.components.ActivityFeed} target={`client:${id}`} />
 * ```
 */
import { formatDateTime } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, PersonName, useCan, useMe, usePeople, webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Button, Textarea } from "@hakeee/ui";
import { useRef, useState, type ReactNode } from "react";
import { activityContract, type ActivityFeedProps, type Comment, type CommentsProps } from "./contract.js";
import { activityStrings } from "./strings.js";

export { activityStrings } from "./strings.js";

const mod = webModule({ contract: activityContract, strings: activityStrings });
type T = ReturnType<typeof mod.useT>;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function problemText(t: T, error: unknown) {
  return error instanceof ModuleRpcError && error.status === 403 ? t("error.forbidden") : t("error.other");
}

/** `@Name` at the caret, while typing it. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([\p{L}\p{N}._-]{0,30})$/u.exec(text.slice(0, caret));
  return m ? { start: caret - m[2]!.length - 1, query: m[2]! } : null;
}

/** Highlights `@Name` of the people mentioned. */
function Text({ text, names }: { text: string; names: readonly string[] }) {
  if (!names.length) return <>{text}</>;
  const escaped = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((a, b) => b.length - a.length);
  const parts = text.split(new RegExp(`(@(?:${escaped.join("|")}))`, "g"));
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <strong key={i} className="font-medium text-primary">
            {p}
          </strong>
        ) : (
          p
        ),
      )}
    </>
  );
}

/**
 * A comment box: typing `@` offers the people whose names match; picking one
 * puts `@Name` in the text and mentions them if the name is still there when sent.
 */
function Composer({
  label,
  initial = "",
  initialMentions = [],
  submitLabel,
  onSubmit,
  onCancel,
}: {
  label: string;
  initial?: string;
  initialMentions?: readonly number[];
  submitLabel: string;
  onSubmit: (text: string, mentions: number[]) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const t = mod.useT();
  const people = usePeople();
  const me = useMe();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(initial);
  const [picked, setPicked] = useState<number[]>([...initialMentions]);
  const [typing, setTyping] = useState<{ start: number; query: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const suggestions = typing && people ? people.filter((p) => p.id !== me && fold(p.name).includes(fold(typing.query))).slice(0, 6) : [];

  const pick = (id: number, name: string) => {
    if (!typing) return;
    const caret = ref.current?.selectionStart ?? text.length;
    const next = `${text.slice(0, typing.start)}@${name} ${text.slice(caret)}`;
    setText(next);
    setPicked((p) => (p.includes(id) ? p : [...p, id]));
    setTyping(null);
    requestAnimationFrame(() => ref.current?.focus());
  };
  const send = async () => {
    const mentions = picked.filter((id) => {
      const name = people?.find((p) => p.id === id)?.name;
      return name !== undefined && text.includes(`@${name}`);
    });
    setBusy(true);
    const ok = await onSubmit(text.trim(), mentions);
    setBusy(false);
    if (ok && !initial) {
      setText("");
      setPicked([]);
    }
  };

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <Textarea
        ref={ref}
        aria-label={label}
        rows={2}
        value={text}
        maxLength={10_000}
        onChange={(e) => {
          setText(e.target.value);
          setTyping(mentionAt(e.target.value, e.target.selectionStart ?? e.target.value.length));
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setTyping(null);
          if (e.key === "Enter" && suggestions.length && typing) {
            e.preventDefault();
            pick(suggestions[0]!.id, suggestions[0]!.name);
          }
        }}
      />
      {suggestions.length > 0 && (
        <ul className="flex flex-wrap gap-1" aria-label={t("mentionPeople")}>
          {suggestions.map((p) => (
            <li key={p.id}>
              <Button type="button" size="sm" variant="secondary" className="h-7 px-2" onClick={() => pick(p.id, p.name)}>
                @{p.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={busy || !text.trim()}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            {t("cancel")}
          </Button>
        )}
        {!initial && <span className="text-xs text-muted-foreground">{t("writeHint")}</span>}
      </div>
    </form>
  );
}

function useRun() {
  const t = mod.useT();
  const api = mod.useModule(activityContract);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      await api.invalidateAll();
      return true;
    } catch (error) {
      setProblem(problemText(t, error));
      return false;
    }
  };
  const shown: ReactNode = problem && (
    <Alert variant="destructive">
      <AlertDescription>{problem}</AlertDescription>
    </Alert>
  );
  return { run, problem: shown };
}

/** One comment: who, when, the text with mentions; edit and remove for its author (remove for managers too); reply. */
function CommentItem({ comment, replies, run }: { comment: Comment; replies: readonly Comment[]; run: (a: () => Promise<unknown>) => Promise<boolean> }) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(activityContract);
  const me = useMe();
  const people = usePeople();
  const manager = useCan("activity:manageAll");
  const [editing, setEditing] = useState(false);
  const [replying, setReplying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const mine = me !== undefined && comment.authorId === me;
  const names = comment.mentions.map((id) => people?.find((p) => p.id === id)?.name).filter((n): n is string => !!n);

  return (
    <li className="space-y-2" data-comment={comment.id}>
      <div className="flex flex-wrap items-baseline gap-2 text-xs text-muted-foreground">
        {comment.authorId === null ? <span>{t("formerUser")}</span> : <PersonName id={comment.authorId} className="text-sm font-medium text-foreground" />}
        <time dateTime={comment.createdAt}>{formatDateTime(comment.createdAt, language, zone())}</time>
        {comment.editedAt && <span>· {t("edited")}</span>}
      </div>
      {editing ? (
        <Composer
          label={t("edit")}
          initial={comment.text}
          initialMentions={comment.mentions}
          submitLabel={t("save")}
          onCancel={() => setEditing(false)}
          onSubmit={async (text, mentions) => {
            const ok = await run(() => api.commands.edit.call({ id: comment.id, text, mentions }));
            if (ok) setEditing(false);
            return ok;
          }}
        />
      ) : (
        <p className="whitespace-pre-wrap text-sm">
          <Text text={comment.text} names={names} />
        </p>
      )}
      {!editing && (
        <div className="flex flex-wrap items-center gap-1">
          {comment.parentId === null && (
            <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setReplying(!replying)}>
              {t("reply")}
            </Button>
          )}
          {mine && (
            <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setEditing(true)}>
              {t("edit")}
            </Button>
          )}
          {(mine || manager) &&
            (confirming ? (
              <>
                <span className="text-xs">{t("confirmRemove")}</span>
                <Button size="sm" variant="destructive" className="h-7 px-2" onClick={() => void run(() => api.commands.remove.call({ id: comment.id }))}>
                  {t("remove")}
                </Button>
                <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setConfirming(false)}>
                  {t("cancel")}
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setConfirming(true)}>
                {t("remove")}
              </Button>
            ))}
        </div>
      )}
      {(replies.length > 0 || replying) && (
        <ul className="space-y-3 border-l-2 pl-4">
          {replies.map((r) => (
            <CommentItem key={r.id} comment={r} replies={[]} run={run} />
          ))}
          {replying && (
            <li>
              <Composer
                label={t("replyTo")}
                submitLabel={t("reply")}
                onCancel={() => setReplying(false)}
                onSubmit={async (text, mentions) => {
                  const ok = await run(() => api.commands.comment.call({ target: comment.target, text, parentId: comment.id, mentions }));
                  if (ok) setReplying(false);
                  return ok;
                }}
              />
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

/** A record's discussion: comments oldest first, each with its replies, and a box to write one. */
export function Comments({ target, title }: CommentsProps) {
  const t = mod.useT();
  const api = mod.useModule(activityContract);
  const list = api.queries.comments.useQuery({ target });
  const { run, problem } = useRun();
  const all = list.data ?? [];
  const top = all.filter((c) => c.parentId === null);
  return (
    <section className="space-y-4" aria-label={title ?? t("comments")}>
      <h2 className="text-lg font-semibold">{title ?? t("comments")}</h2>
      {list.isSuccess && !top.length && <p className="text-sm text-muted-foreground">{t("nothing")}</p>}
      <ul className="space-y-4">
        {top.map((c) => (
          <CommentItem key={c.id} comment={c} replies={all.filter((r) => r.parentId === c.id)} run={run} />
        ))}
      </ul>
      {problem}
      <Composer label={t("write")} submitLabel={t("send")} onSubmit={(text, mentions) => run(() => api.commands.comment.call({ target, text, mentions }))} />
    </section>
  );
}

/** A record's history, newest first: comments (with their replies) and what the modules did. */
export function ActivityFeed({ target, title, composer = true }: ActivityFeedProps) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(activityContract);
  const feed = api.queries.feed.useQuery({ target, language });
  const comments = api.queries.comments.useQuery({ target });
  const { run, problem } = useRun();
  const items = feed.data ?? [];
  const all = comments.data ?? [];
  return (
    <section className="space-y-4" aria-label={title ?? t("activity")}>
      <h2 className="text-lg font-semibold">{title ?? t("activity")}</h2>
      {composer && (
        <Composer label={t("write")} submitLabel={t("send")} onSubmit={(text, mentions) => run(() => api.commands.comment.call({ target, text, mentions }))} />
      )}
      {problem}
      {feed.isSuccess && !items.length && <p className="text-sm text-muted-foreground">{t("nothingHappened")}</p>}
      <ol className="space-y-4 border-l pl-4">
        {items.map((item) =>
          item.kind === "comment" ? (
            <CommentItem key={`c${item.comment.id}`} comment={item.comment} replies={all.filter((r) => r.parentId === item.comment.id)} run={run} />
          ) : (
            <li key={`e${item.id}`} className="flex flex-wrap items-baseline gap-2 text-sm text-muted-foreground" data-event={item.source}>
              <span className="text-foreground">{item.text}</span>
              {item.actorId !== null && <PersonName id={item.actorId} />}
              <time dateTime={item.at} className="text-xs">
                {formatDateTime(item.at, language, zone())}
              </time>
            </li>
          ),
        )}
      </ol>
    </section>
  );
}

/** The activity web module: `Comments` and `ActivityFeed`. */
export const activityWeb = mod.define({ components: { Comments, ActivityFeed } });
export default activityWeb;
