/**
 * The calendar web part: the caller's subscriptions page, and
 * `CalendarFeeds` for a record's page ("subscribe to this course"). Feed
 * links point at the app's public routes, so the app sets
 * `createWebHost({ publicUrl })`. Others show the panel through the contract:
 *
 * ```tsx
 * <mod.Component of={calendarContract.components.CalendarFeeds} kind="course" param={String(course.id)} />
 * ```
 */
import { formatDateTime } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, useWebHost, webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Button, CopyField, Field } from "@hakeee/ui";
import { useState, type ReactNode } from "react";
import { calendarContract, type CalendarFeedsProps, type Feed } from "./contract.js";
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

/** Creating and revoking feeds, with the one-time link of the last one created. */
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
  return {
    mine: calendar.queries.mine.useQuery({}),
    problem,
    created,
    dismiss: () => setCreated(null),
    create: async (kind: string, param?: string) => {
      const result = await run(() => calendar.commands.create.call({ kind, ...(param ? { param } : {}) }));
      if (result) setCreated(result);
    },
    revoke: (id: number) => run(() => calendar.commands.revoke.call({ id })),
  };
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

function FeedList({ feeds, onRevoke }: { feeds: readonly Feed[]; onRevoke: (id: number) => unknown }) {
  const t = mod.useT();
  const language = useLanguage();
  const [confirming, setConfirming] = useState<number | null>(null);
  const when = (iso: string) => formatDateTime(iso, language, timeZone());
  return (
    <ul className="divide-y rounded-lg border">
      {feeds.map((feed) => (
        <li key={feed.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm" data-feed={feed.id}>
          <span className="font-medium">{feed.label}</span>
          <span className="text-muted-foreground">{t("created", { date: when(feed.createdAt) })}</span>
          <span className="text-muted-foreground">{feed.lastUsedAt ? t("lastUsed", { date: when(feed.lastUsedAt) }) : t("neverUsed")}</span>
          <span className="ml-auto flex items-center gap-1">
            {confirming === feed.id ? (
              <>
                <span>{t("confirmRevoke", { label: feed.label })}</span>
                <Button size="sm" variant="destructive" onClick={() => void onRevoke(feed.id)}>
                  {t("confirmYes")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                  {t("cancel")}
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setConfirming(feed.id)}>
                {t("revoke")}
              </Button>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function FeedsPage() {
  const t = mod.useT();
  const calendar = mod.useModule(calendarContract);
  const kinds = calendar.queries.kinds.useQuery({});
  const feeds = useFeeds();
  // Kinds that need a choice (a course) are subscribed to from that record's page.
  const offered = (kinds.data ?? []).filter((k) => !k.needsParam);
  const [kind, setKind] = useState<string | undefined>(undefined);
  const chosen = kind ?? offered[0]?.kind;

  return (
    <main className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
      </header>
      {feeds.created ? (
        <NewLink path={feeds.created.path} onDone={feeds.dismiss} />
      ) : (
        offered.length > 0 && (
          <div className="flex flex-wrap items-end gap-2">
            {offered.length > 1 && (
              <Field label={t("kind")}>
                <select className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={chosen} onChange={(e) => setKind(e.target.value)}>
                  {offered.map((k) => (
                    <option key={k.kind} value={k.kind}>
                      {k.label}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Button onClick={() => chosen && void feeds.create(chosen)}>{t("create")}</Button>
          </div>
        )
      )}
      <Problem>{feeds.problem}</Problem>
      {feeds.mine.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : feeds.mine.isError ? (
        <Problem>{problemText(t, feeds.mine.error)}</Problem>
      ) : feeds.mine.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <FeedList feeds={feeds.mine.data} onRevoke={feeds.revoke} />
      )}
    </main>
  );
}

/** One kind's subscriptions (for one record, with `param`), with a button to create one. */
export function CalendarFeeds({ kind, param = "", title }: CalendarFeedsProps) {
  const t = mod.useT();
  const feeds = useFeeds();
  const mine = (feeds.mine.data ?? []).filter((f) => f.kind === kind && f.param === param);
  return (
    <section className="space-y-3" aria-label={title ?? t("panelTitle")}>
      <h2 className="text-lg font-semibold">{title ?? t("panelTitle")}</h2>
      {feeds.created ? (
        <NewLink path={feeds.created.path} onDone={feeds.dismiss} />
      ) : (
        <Button variant="secondary" onClick={() => void feeds.create(kind, param)}>
          {t("create")}
        </Button>
      )}
      <Problem>{feeds.problem}</Problem>
      {mine.length > 0 && <FeedList feeds={mine} onRevoke={feeds.revoke} />}
    </section>
  );
}

/** The calendar web module: the subscriptions page, a nav entry and `CalendarFeeds`. */
export const calendarWeb = mod.define({
  pages: { feeds: FeedsPage },
  components: { CalendarFeeds },
  nav: [{ label: (t) => t("nav"), to: calendarContract.pages.feeds, order: 90 }],
});
export default calendarWeb;
