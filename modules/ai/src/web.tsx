/**
 * The AI web part: the settings page (on or off, consent for cloud models,
 * usage) and `DraftButton` for other modules' editors. Install `aiWeb` with
 * the app's web modules; editors show the button through the contract:
 *
 * ```tsx
 * <mod.Component of={aiContract.components.DraftButton} task="lessonNote" facts={{ dog: "Rex" }} onDraft={setText} />
 * ```
 *
 * The button asks for the whole draft at once (`draft`); the module's
 * streaming route is there for apps that want text to appear as it's written.
 * With a knowledge base (`createAiServer({ knowledge })`), drafts can draw on
 * it (`knowledge`) and `AskKnowledge` (also the `ask` page) answers questions
 * from it, citing the pages.
 */
import { formatDate, formatNumber } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, useCan, useNavigateHref, usePersonName, useWebHost, webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Button, Checkbox, renderInline, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea } from "@hakeee/ui";
import { useState, type ReactNode, type SubmitEvent } from "react";
import { aiContract, type Answer, type AskKnowledgeProps, type DraftButtonProps, type Source } from "./contract.js";
import { aiStrings } from "./strings.js";

export { aiStrings } from "./strings.js";

const mod = webModule({ contract: aiContract, strings: aiStrings });
type T = ReturnType<typeof mod.useT>;

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError) {
    if (error.status === 409) return t("error.off");
    if (error.status === 503) return t("error.unavailable");
    if (error.status === 504) return t("error.timeout");
    if (error.status === 403) return t("error.forbidden");
    if (error.status === 400 && /consent/.test(error.message)) return t("error.consent");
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

// --- settings -------------------------------------------------------------------------

function SettingsPage() {
  const t = mod.useT();
  const ai = mod.useModule(aiContract);
  const status = ai.queries.status.useQuery({});
  const manager = useCan("ai:manage");

  return (
    <main className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
      </header>
      {status.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : status.isError ? (
        <Problem>{problemText(t, status.error)}</Problem>
      ) : (
        <section className="space-y-1 text-sm" aria-label={t("title")}>
          <p role="status">
            {!status.data.enabled
              ? t("status.off")
              : status.data.provider
                ? t(`status.${status.data.provider.kind}`, { model: status.data.provider.model })
                : t("status.none")}
          </p>
          {status.data.tasks.length > 0 && <p className="text-muted-foreground">{t("tasks", { tasks: status.data.tasks.map((x) => x.label).join(", ") })}</p>}
        </section>
      )}
      {manager && <Settings />}
      {manager && <Usage />}
    </main>
  );
}

function Settings() {
  const t = mod.useT();
  const language = useLanguage();
  const ai = mod.useModule(aiContract);
  const settings = ai.queries.settings.useQuery({});
  const [draft, setDraft] = useState<{ enabled: boolean; allowCloud: boolean } | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (!settings.data) return null;
  const current = draft ?? { enabled: settings.data.enabled, allowCloud: settings.data.allowCloud };
  // Consent is asked for when cloud models are being allowed now, not when they already are.
  const asking = current.allowCloud && !settings.data.allowCloud;
  const consentText = t("consentText");

  const save = async () => {
    setProblem(null);
    setSaved(false);
    if (asking && !agreed) return setProblem(t("error.consent"));
    try {
      await ai.commands.saveSettings.call({ ...current, ...(asking ? { consentText } : {}) });
      setDraft(null);
      setAgreed(false);
      setSaved(true);
    } catch (error) {
      setProblem(problemText(t, error));
    } finally {
      await ai.invalidateAll();
    }
  };

  return (
    <section className="space-y-4" aria-label={t("settings")}>
      <h2 className="text-lg font-semibold">{t("settings")}</h2>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox aria-label={t("enabled")} checked={current.enabled} onCheckedChange={(v) => setDraft({ ...current, enabled: v === true })} />
        {t("enabled")}
      </label>
      <div className="space-y-1">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox aria-label={t("allowCloud")} checked={current.allowCloud} disabled={!current.enabled} onCheckedChange={(v) => setDraft({ ...current, allowCloud: v === true })} />
          {t("allowCloud")}
        </label>
        <p className="pl-6 text-xs text-muted-foreground">{t("allowCloud.hint")}</p>
      </div>
      {asking && (
        <div className="space-y-2 rounded-lg border p-4 text-sm" role="group" aria-label={t("consentTitle")}>
          <p className="font-medium">{t("consentTitle")}</p>
          <p>{consentText}</p>
          <label className="flex items-center gap-2">
            <Checkbox aria-label={t("consentAgree")} checked={agreed} onCheckedChange={(v) => setAgreed(v === true)} />
            {t("consentAgree")}
          </label>
        </div>
      )}
      {!asking && settings.data.allowCloud && current.allowCloud && settings.data.consentText && (
        <ConsentRecord by={settings.data.consentBy} at={settings.data.consentAt} text={settings.data.consentText} />
      )}
      <Problem>{problem}</Problem>
      <div className="flex items-center gap-2">
        <Button onClick={() => void save()} disabled={draft === null}>
          {t("save")}
        </Button>
        {saved && (
          <span role="status" className="text-sm text-muted-foreground">
            {t("saved")}
          </span>
        )}
      </div>
    </section>
  );
}

/** Who agreed to cloud models, when, and to what text. */
function ConsentRecord({ by, at, text }: { by: number | null; at: string | null; text: string }) {
  const t = mod.useT();
  const language = useLanguage();
  const name = usePersonName(by);
  return (
    <figure className="space-y-1 text-sm text-muted-foreground">
      <figcaption>{t("consentGiven", { name: name ?? (by === null ? "?" : `#${by}`), date: at ? formatDate(at.slice(0, 10), language) : "?" })}</figcaption>
      <blockquote>“{text}”</blockquote>
    </figure>
  );
}

function Usage() {
  const t = mod.useT();
  const language = useLanguage();
  const ai = mod.useModule(aiContract);
  const usage = ai.queries.usage.useQuery({ days: 30 });
  const n = (value: number) => formatNumber(value, language);
  return (
    <section className="space-y-3" aria-label={t("usage")}>
      <h2 className="text-lg font-semibold">{t("usage")}</h2>
      {usage.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : usage.isError ? (
        <Problem>{problemText(t, usage.error)}</Problem>
      ) : usage.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noUsage")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("usage.task")}</TableHead>
              <TableHead>{t("usage.model")}</TableHead>
              <TableHead className="text-right">{t("usage.calls")}</TableHead>
              <TableHead className="text-right">{t("usage.failed")}</TableHead>
              <TableHead className="text-right">{t("usage.avg")}</TableHead>
              <TableHead className="text-right">{t("usage.chars")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {usage.data.map((u) => (
              <TableRow key={`${u.task}|${u.provider}|${u.kind}`}>
                <TableCell>{u.task}</TableCell>
                <TableCell>
                  {u.provider} ({u.kind})
                </TableCell>
                <TableCell className="text-right">{n(u.calls)}</TableCell>
                <TableCell className="text-right">{n(u.failed)}</TableCell>
                <TableCell className="text-right">{t("seconds", { seconds: formatNumber(u.avgMs / 1000, language, { maximumFractionDigits: 1 }) })}</TableCell>
                <TableCell className="text-right">
                  {n(u.inputChars)} / {n(u.outputChars)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

// --- draft button ---------------------------------------------------------------------

/** "Draft with AI" for an editor; nothing while AI is off, no model is available or the task isn't the app's. */
export function DraftButton({ task, facts, material, instruction, knowledge, onDraft, label }: DraftButtonProps) {
  const t = mod.useT();
  const language = useLanguage();
  const ai = mod.useModule(aiContract);
  const status = ai.queries.status.useQuery({});
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState<string | null>(null);
  const [used, setUsed] = useState<readonly Source[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  if (!status.data?.enabled || !status.data.provider || !status.data.tasks.some((x) => x.key === task)) return null;
  const spec = knowledge && status.data.knowledge ? (knowledge === true ? {} : knowledge) : undefined;

  const draft = async () => {
    setBusy(true);
    setProblem(null);
    setModel(null);
    setUsed([]);
    try {
      const result = await ai.commands.draft.call({
        task,
        language,
        ...(facts ? { facts: { ...facts } } : {}),
        ...(material ? { material: [...material] } : {}),
        ...(instruction ? { instruction } : {}),
        ...(spec
          ? { knowledge: { ...(spec.query ? { query: spec.query } : {}), ...(spec.tags ? { tags: [...spec.tags] } : {}), ...(spec.refs ? { refs: [...spec.refs] } : {}) } }
          : {}),
      });
      onDraft(result.text, result.sources);
      setModel(result.model);
      setUsed(result.sources);
    } catch (error) {
      setProblem(problemText(t, error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1">
      <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void draft()}>
        {busy ? t("drafting") : (label ?? t("draft"))}
      </Button>
      {model && (
        <p role="status" className="text-xs text-muted-foreground">
          {t("drafted", { model })}
        </p>
      )}
      {used.length > 0 && <Sources label={t("basedOn")} sources={used} />}
      {problem && <p className="text-xs text-destructive">{problem}</p>}
    </div>
  );
}

// --- knowledge -------------------------------------------------------------------------

/** A source's page in this app, if the module showing it is installed. */
function useSourceHref() {
  const host = useWebHost();
  return (source: Source) => {
    const link = source.link;
    const route = link && host.routes.find((r) => r.page.contractId === link.module && r.page.name === link.page);
    return route ? host.href(route.page, link.params as never) : undefined;
  };
}

/** The pages a draft or answer drew on, numbered like the answer's citations, linked to their pages. */
function Sources({ label, sources, numbered = false }: { label: string; sources: readonly Source[]; numbered?: boolean }) {
  const hrefOf = useSourceHref();
  const navigate = useNavigateHref();
  return (
    <div className="text-xs text-muted-foreground" data-sources>
      <span>{label} </span>
      <ol className={numbered ? "mt-1 space-y-0.5" : "inline"}>
        {sources.map((source, i) => {
          const href = hrefOf(source);
          const text = source.heading ? `${source.title} — ${source.heading}` : source.title;
          return (
            <li key={`${source.ref}-${i}`} className={numbered ? "flex gap-1.5" : "inline after:content-[',_'] last:after:content-none"} data-source={source.ref}>
              {numbered && <span className="tabular-nums">[{i + 1}]</span>}
              {href ? (
                <a href={href} onClick={navigate(href)} className="text-foreground underline-offset-4 hover:underline">
                  {text}
                </a>
              ) : (
                <span className="text-foreground">{text}</span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const INLINE = { pages: new Map(), labels: { untitled: "", missingPage: "" } as never };

/** "[2]" in an answer as a small link to that source. */
function Cited({ text, sources }: { text: string; sources: readonly Source[] }) {
  const hrefOf = useSourceHref();
  const navigate = useNavigateHref();
  const parts = text.split(/(\[\d+\])/g);
  return (
    <p className="whitespace-pre-wrap text-sm">
      {parts.map((part, i) => {
        const n = part.match(/^\[(\d+)\]$/)?.[1];
        const source = n ? sources[Number(n) - 1] : undefined;
        const href = source && hrefOf(source);
        // Models write a little markdown (**bold**, *italic*, `code`): shown as such, never as HTML.
        if (!source) return <span key={i}>{renderInline(part, INLINE)}</span>;
        return (
          <sup key={i} className="mx-0.5">
            {href ? (
              <a href={href} onClick={navigate(href)} title={source.title} className="text-primary hover:underline">
                [{n}]
              </a>
            ) : (
              <span title={source.title}>[{n}]</span>
            )}
          </sup>
        );
      })}
    </p>
  );
}

/** A question box that answers from the knowledge base, with the pages it used. Nothing while AI is off or there's nothing to ask. */
export function AskKnowledge({ tags, title }: AskKnowledgeProps) {
  const t = mod.useT();
  const language = useLanguage();
  const ai = mod.useModule(aiContract);
  const status = ai.queries.status.useQuery({});
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState<{ question: string; answer: Answer } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!status.data?.enabled || !status.data.provider || !status.data.knowledge) return null;

  const ask = async (event: SubmitEvent) => {
    event.preventDefault();
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      setAsked({ question: q, answer: await ai.commands.ask.call({ question: q, language, ...(tags ? { tags: [...tags] } : {}) }) });
    } catch (error) {
      setProblem(problemText(t, error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3" aria-label={title ?? t("ask.title")}>
      {title && <h2 className="text-lg font-semibold">{title}</h2>}
      <form className="space-y-2" onSubmit={(e) => void ask(e)}>
        <Textarea
          aria-label={t("ask.question")}
          placeholder={t("ask.placeholder")}
          rows={2}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <Button type="submit" size="sm" disabled={busy || !question.trim()}>
          {busy ? t("ask.thinking") : t("ask.submit")}
        </Button>
      </form>
      {problem && <Problem>{problem}</Problem>}
      {asked && (
        <div className="space-y-2 rounded-lg border bg-card p-3" role="status" data-answer>
          <p className="text-xs font-medium text-muted-foreground">{asked.question}</p>
          {!asked.answer.text ? (
            <p className="text-sm text-muted-foreground">{t("ask.nothing")}</p>
          ) : asked.answer.general ? (
            <>
              <p className="rounded-md bg-warning/15 px-2 py-1 text-xs font-medium" data-general>
                {t("ask.general")}
              </p>
              <Cited text={asked.answer.text} sources={[]} />
              <p className="text-xs text-muted-foreground">{t("ask.checkGeneral", { model: asked.answer.model ?? "" })}</p>
            </>
          ) : (
            <>
              <Cited text={asked.answer.text} sources={asked.answer.sources} />
              <Sources label={t("ask.sources")} sources={asked.answer.sources} numbered />
              <p className="text-xs text-muted-foreground">{t("ask.check", { model: asked.answer.model ?? "" })}</p>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function AskPage() {
  const t = mod.useT();
  const ai = mod.useModule(aiContract);
  const status = ai.queries.status.useQuery({});
  return (
    <main className="max-w-3xl space-y-4">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("ask.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("ask.intro")}</p>
      </header>
      {status.data && !(status.data.enabled && status.data.provider && status.data.knowledge) && (
        <p className="text-sm text-muted-foreground">{!status.data.enabled ? t("status.off") : !status.data.knowledge ? t("ask.noKnowledge") : t("status.none")}</p>
      )}
      <AskKnowledge />
    </main>
  );
}

/** The AI web module: the settings and ask pages, nav entries, `DraftButton` and `AskKnowledge`. */
export const aiWeb = mod.define({
  pages: { settings: SettingsPage, ask: AskPage },
  components: { DraftButton, AskKnowledge },
  nav: [
    { label: (t) => t("ask.nav"), to: aiContract.pages.ask, order: 61 },
    { label: (t) => t("nav"), to: aiContract.pages.settings, order: 85 },
  ],
});
export default aiWeb;
