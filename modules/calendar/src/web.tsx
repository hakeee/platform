/**
 * The calendar web part: the caller's links, each arranged from the app's
 * sources (a page, and `CalendarLinks` for settings), and `CalendarFeeds` for
 * a record's page ("subscribe to this course"). Feed
 * links point at the app's public routes, so the app sets
 * `createWebHost({ publicUrl })`. Others show the panel through the contract:
 *
 * ```tsx
 * <mod.Component of={calendarContract.components.CalendarFeeds} name={course.name} parts={[{ source: "sessions", picks: { course: [String(course.id)] } }]} />
 * ```
 */
import { formatDate, formatDateTime } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, useWebHost, webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Button, CopyField, Field, Input } from "@hakeee/ui";
import { useState, type ReactNode } from "react";
import { calendarContract, type CalendarFeedsProps, type Feed, type FeedPart, type FeedSource } from "./contract.js";
import { calendarStrings } from "./strings.js";

export { calendarStrings } from "./strings.js";

const mod = webModule({ contract: calendarContract, strings: calendarStrings });
type T = ReturnType<typeof mod.useT>;
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function problemText(t: T, error: unknown): string {
  return error instanceof ModuleRpcError && (error.status === 404 || error.status === 400) ? t("error.notFound") : t("error.other");
}

function Problem({ children }: { children: ReactNode }) {
  return children ? (
    <Alert variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  ) : null;
}

/** Making, changing and stopping links, with the one-time address of the last one made. */
function useFeeds() {
  const t = mod.useT();
  const calendar = mod.useModule(calendarContract);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<{ feed: Feed; path: string } | null>(null);
  const run = async <R,>(action: () => Promise<R>): Promise<R | undefined> => {
    setProblem(null);
    try {
      return await action();
    } catch (error) {
      setProblem(problemText(t, error));
      return undefined;
    } finally {
      await calendar.queries.mine.invalidate();
    }
  };
  const show = (result: { feed: Feed; path: string } | undefined) => {
    if (result) setCreated(result);
    return !!result;
  };
  return {
    mine: calendar.queries.mine.useQuery({}),
    problem,
    created,
    dismiss: () => setCreated(null),
    create: async (draft: Draft) => show(await run(() => calendar.commands.create.call(draft))),
    update: async (id: number, draft: Draft) => !!(await run(() => calendar.commands.update.call({ id, ...draft }))),
    renew: async (id: number) => show(await run(() => calendar.commands.renew.call({ id }))),
    revoke: (id: number) => run(() => calendar.commands.revoke.call({ id })),
  };
}
type Feeds = ReturnType<typeof useFeeds>;
type Draft = { name: string; parts: FeedPart[] };

const useSources = () => mod.useModule(calendarContract).queries.sources.useQuery({ language: useLanguage() }).data ?? [];
const startOf = (source: FeedSource): FeedPart => ({
  source: source.source,
  picks: Object.fromEntries(source.fields.filter((f) => f.initial.length).map((f) => [f.key, f.initial])),
});

/** What's in a part, in words: "Sessions: Me · Private lessons", or "Sessions: Everyone". */
function describe(part: FeedPart, sources: readonly FeedSource[]): string {
  const source = sources.find((s) => s.source === part.source);
  if (!source) return part.source;
  const picked = source.fields.flatMap((f) => {
    const values = part.picks[f.key] ?? [];
    return values.length ? [values.map((v) => f.choices.find((c) => c.value === v)?.label ?? "?").join(", ")] : [];
  });
  const all = source.fields[0]?.all;
  return picked.length || all ? `${source.label}: ${picked.length ? picked.join(" · ") : all}` : source.label;
}

function NewLink({ path, onDone }: { path: string; onDone: () => void }) {
  const t = mod.useT();
  const url = useWebHost().publicUrl(path);
  return (
    <Alert role="status">
      <AlertDescription className="space-y-3">
        <p className="font-medium">{t("new.title")}</p>
        {url ? (
          <>
            <CopyField value={url} label={t("copy")} />
            <p>{t("new.once")}</p>
            <p className="text-muted-foreground">{t("new.how")}</p>
            <div className="flex gap-2">
              <Button asChild variant="secondary" size="sm">
                <a href={url.replace(/^https?:/, "webcal:")}>{t("new.open")}</a>
              </Button>
              <Button size="sm" onClick={onDone}>
                {t("new.done")}
              </Button>
            </div>
          </>
        ) : (
          <p>{t("noPublicUrl")}</p>
        )}
      </AlertDescription>
    </Alert>
  );
}

/** Arranging a link: its name, and one or more parts, each narrowed by what's picked. */
function FeedForm({ feed, onSave, onCancel }: { feed?: Feed; onSave: (draft: Draft) => Promise<boolean>; onCancel: () => void }) {
  const t = mod.useT();
  const language = useLanguage();
  const calendar = mod.useModule(calendarContract);
  const sources = useSources();
  const [parts, setParts] = useState<FeedPart[] | null>(feed?.parts ?? null);
  const [name, setName] = useState<string | null>(feed?.name ?? null);
  const [busy, setBusy] = useState(false);
  const shown = parts ?? (sources[0] ? [startOf(sources[0])] : []);
  const preview = calendar.queries.preview.useQuery(
    { parts: shown },
    { enabled: shown.length > 0, placeholderData: (before: unknown) => before as never },
  ).data;
  if (!sources.length) return null;
  // Until they name it themselves, it's called after what's in it.
  const called =
    name ??
    shown
      .map((p) => describe(p, sources))
      .join(" + ")
      .slice(0, 100);
  const change = (index: number, part: FeedPart) => setParts(shown.map((p, i) => (i === index ? part : p)));
  return (
    <form
      className="space-y-4 rounded-lg border p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        await onSave({ name: called.trim(), parts: shown });
        setBusy(false);
      }}
    >
      <Field label={t("name")} hint={t("nameHint")}>
        <Input required maxLength={100} value={called} onChange={(e) => setName(e.target.value)} />
      </Field>
      {shown.map((part, index) => {
        const source = sources.find((s) => s.source === part.source);
        return (
          <fieldset
            key={index}
            className={shown.length > 1 ? "min-w-0 space-y-3 rounded-lg border p-3" : "min-w-0 space-y-3"}
            aria-label={t("part", { n: index + 1 })}
          >
            {(sources.length > 1 || shown.length > 1) && (
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex min-w-0 items-center gap-2 text-sm font-medium">
                  {t("from")}
                  <select
                    className="h-9 min-w-0 rounded-md border border-input bg-background px-2 text-sm"
                    value={part.source}
                    onChange={(e) => change(index, startOf(sources.find((s) => s.source === e.target.value)!))}
                  >
                    {!source && <option value={part.source}>{part.source}</option>}
                    {sources.map((s) => (
                      <option key={s.source} value={s.source}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
                {shown.length > 1 && (
                  <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={() => setParts(shown.filter((_, i) => i !== index))}>
                    {t("removePart")}
                  </Button>
                )}
              </div>
            )}
            {source?.fields.map((field) => (
              <Picks
                key={field.key}
                field={field}
                picked={part.picks[field.key] ?? []}
                onChange={(values) => {
                  const { [field.key]: _before, ...rest } = part.picks;
                  change(index, { ...part, picks: values.length ? { ...rest, [field.key]: values } : rest });
                }}
              />
            ))}
            {!!source?.details.length && (
              <Chips
                label={t("details")}
                hint={t("detailsHint")}
                choices={source.details.map((d) => ({ value: d.key, label: d.label }))}
                on={part.details ?? source.details.filter((d) => d.initial).map((d) => d.key)}
                onChange={(details) => change(index, { ...part, details })}
              />
            )}
          </fieldset>
        );
      })}
      {shown.length > 1 && <p className="text-xs text-muted-foreground">{t("parts")}</p>}
      {shown.length < 10 && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setParts([...shown, startOf(sources.find((s) => !shown.some((p) => p.source === s.source)) ?? sources[0]!)])}
        >
          + {t("addPart")}
        </Button>
      )}
      {preview && (
        <div className="space-y-1 rounded-md bg-muted/50 p-3 text-sm" role="status">
          <p className="font-medium">{t.plural("previewCount", preview.count)}</p>
          {preview.next.length ? (
            <>
              <p className="text-muted-foreground">{t("previewNext")}</p>
              <ul className="space-y-1.5">
                {preview.next.map((e, i) => (
                  <li key={i}>
                    <span className="tabular-nums text-muted-foreground">
                      {formatDate(e.date, language)}
                      {e.time && ` ${e.time}`}
                    </span>{" "}
                    {e.summary}
                    {e.url && (
                      <>
                        {" "}
                        <a href={e.url} target="_blank" rel="noreferrer" className="text-muted-foreground underline">
                          {t("openEvent")}
                        </a>
                      </>
                    )}
                    {e.description && <span className="block whitespace-pre-line pl-3 text-muted-foreground">{e.description}</span>}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-muted-foreground">{t("previewNone")}</p>
          )}
        </div>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || !called.trim()}>
          {t(feed ? "save" : "create")}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}

/** One field's choices as chips to switch on and off; none on is everything. */
function Picks({ field, picked, onChange }: { field: FeedSource["fields"][number]; picked: readonly string[]; onChange: (values: string[]) => void }) {
  const t = mod.useT();
  const offered = field.choices.filter((c) => !c.archived || picked.includes(c.value));
  // Picked before and gone since: it can only be taken out.
  const gone = picked.filter((v) => !field.choices.some((c) => c.value === v)).map((value) => ({ value, label: "?" }));
  if (!offered.length && !gone.length) return null;
  return (
    <Chips
      label={field.label}
      hint={picked.length ? undefined : t("nothingPicked", { all: field.all })}
      choices={[...offered, ...gone]}
      on={picked}
      onChange={onChange}
    />
  );
}

/** Things to switch on and off under a label. */
function Chips({
  label,
  hint,
  choices,
  on,
  onChange,
}: {
  label: string;
  hint?: string;
  choices: readonly { value: string; label: string }[];
  on: readonly string[];
  onChange: (on: string[]) => void;
}) {
  return (
    <div role="group" aria-label={label} className="space-y-1.5">
      <p className="text-sm font-medium">
        {label}
        {hint && <span className="font-normal text-muted-foreground"> · {hint}</span>}
      </p>
      <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto">
        {choices.map((c) => {
          const pressed = on.includes(c.value);
          return (
            <button
              key={c.value}
              type="button"
              aria-pressed={pressed}
              onClick={() => onChange(pressed ? on.filter((v) => v !== c.value) : [...on, c.value])}
              className={`rounded-full border px-3 py-1 text-sm transition-colors ${pressed ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground hover:bg-accent"}`}
            >
              {c.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function FeedList({ feeds, list }: { feeds: Feeds; list: readonly Feed[] }) {
  const t = mod.useT();
  const language = useLanguage();
  const sources = useSources();
  const [open, setOpen] = useState<{ id: number; what: "edit" | "renew" | "revoke" | "saved" } | null>(null);
  const when = (iso: string) => formatDateTime(iso, language, timeZone());
  return (
    <ul className="divide-y rounded-lg border">
      {list.map((feed) => {
        const what = open?.id === feed.id ? open.what : null;
        return (
          <li key={feed.id} className="space-y-3 p-3 text-sm" data-feed={feed.id}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="min-w-0 flex-1 basis-60">
                <p className="font-medium">{feed.name}</p>
                {/* A link still called after what's in it needn't say it twice. */}
                {feed.parts.map((p) => describe(p, sources)).join(" + ") !== feed.name && (
                  <p className="text-muted-foreground">{feed.parts.map((p) => describe(p, sources)).join(" + ")}</p>
                )}
                <p className="text-xs text-muted-foreground">
                  {t("created", { date: when(feed.createdAt) })} · {feed.lastUsedAt ? t("lastUsed", { date: when(feed.lastUsedAt) }) : t("neverUsed")}
                </p>
              </div>
              <span className="flex items-center gap-1">
                <Button size="sm" variant="ghost" onClick={() => setOpen(what === "edit" ? null : { id: feed.id, what: "edit" })}>
                  {t("edit")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setOpen({ id: feed.id, what: "renew" })}>
                  {t("renew")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setOpen({ id: feed.id, what: "revoke" })}>
                  {t("revoke")}
                </Button>
              </span>
            </div>
            {what === "saved" && (
              <p role="status" className="text-muted-foreground">
                {t("saved")}
              </p>
            )}
            {what === "edit" && (
              <FeedForm
                feed={feed}
                onCancel={() => setOpen(null)}
                onSave={async (draft) => {
                  const ok = await feeds.update(feed.id, draft);
                  if (ok) setOpen({ id: feed.id, what: "saved" });
                  return ok;
                }}
              />
            )}
            {(what === "renew" || what === "revoke") && (
              <div className="flex flex-wrap items-center gap-2">
                <span>{t(what === "renew" ? "confirmRenew" : "confirmRevoke", { label: feed.name })}</span>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    setOpen(null);
                    void (what === "renew" ? feeds.renew(feed.id) : feeds.revoke(feed.id));
                  }}
                >
                  {t(what === "renew" ? "confirmRenewYes" : "confirmYes")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setOpen(null)}>
                  {t("cancel")}
                </Button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** All of the caller's links, and arranging a new one. */
function Links() {
  const t = mod.useT();
  const feeds = useFeeds();
  const [arranging, setArranging] = useState(false);
  return (
    <div className="space-y-4">
      {feeds.created ? (
        <NewLink path={feeds.created.path} onDone={feeds.dismiss} />
      ) : arranging ? (
        <FeedForm
          onCancel={() => setArranging(false)}
          onSave={async (draft) => {
            const ok = await feeds.create(draft);
            if (ok) setArranging(false);
            return ok;
          }}
        />
      ) : (
        <Button variant="secondary" onClick={() => setArranging(true)}>
          {t("arrange")}
        </Button>
      )}
      <Problem>{feeds.problem}</Problem>
      {feeds.mine.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : feeds.mine.isError ? (
        <Problem>{problemText(t, feeds.mine.error)}</Problem>
      ) : feeds.mine.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <FeedList feeds={feeds} list={feeds.mine.data} />
      )}
    </div>
  );
}

function FeedsPage() {
  const t = mod.useT();
  return (
    <main className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
      </header>
      <Links />
    </main>
  );
}

/** The same as a section, for the app's settings. */
export function CalendarLinks({ title }: { title?: string }) {
  const t = mod.useT();
  return (
    <section className="space-y-3" aria-label={title ?? t("title")}>
      <h2 className="text-lg font-semibold">{title ?? t("title")}</h2>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <Links />
    </section>
  );
}

/** Whether a link has all of what's picked in one of `wanted`. */
const has = (feed: Feed, wanted: readonly FeedPart[]) =>
  wanted.some((w) =>
    feed.parts.some((p) => p.source === w.source && Object.entries(w.picks).every(([key, values]) => values.every((v) => p.picks[key]?.includes(v)))),
  );

/** The links with a record in them, for its page, with a button for one of its own. */
export function CalendarFeeds({ name, parts, title }: CalendarFeedsProps) {
  const t = mod.useT();
  const feeds = useFeeds();
  const mine = (feeds.mine.data ?? []).filter((f) => has(f, parts));
  return (
    <section className="space-y-3" aria-label={title ?? t("panelTitle")}>
      <h2 className="text-lg font-semibold">{title ?? t("panelTitle")}</h2>
      {feeds.created ? (
        <NewLink path={feeds.created.path} onDone={feeds.dismiss} />
      ) : (
        <Button variant="secondary" onClick={() => void feeds.create({ name, parts: [...parts] })}>
          {t("create")}
        </Button>
      )}
      <Problem>{feeds.problem}</Problem>
      {mine.length > 0 && <FeedList feeds={feeds} list={mine} />}
    </section>
  );
}

/** The calendar web module: the subscriptions page, a nav entry, `CalendarLinks` and `CalendarFeeds`. */
export const calendarWeb = mod.define({
  pages: { feeds: FeedsPage },
  components: { CalendarLinks, CalendarFeeds },
  nav: [{ label: (t) => t("nav"), to: calendarContract.pages.feeds, order: 90 }],
});
export default calendarWeb;
