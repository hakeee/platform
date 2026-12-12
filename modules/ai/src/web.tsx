/**
 * The AI web part: the settings page (on or off, consent for cloud models,
 * usage) and `DraftButton` for other modules' editors. Install `aiWeb` with
 * the app's web modules; editors show the button through the contract:
 *
 * ```tsx
 * <mod.Component of={aiContract.components.DraftButton} task="lessonNote" facts={{ dog: "Rex" }} onDraft={setText} />
 * ```
 *
 * The button and `Assistant` read the module's streaming routes (`/ai/stream`,
 * `/ai/chat/stream`), so text appears as it's written; where those aren't
 * served they ask `draft` and `chat` for the whole answer instead.
 * With a knowledge base (`createAiServer({ knowledge })`), drafts can draw on
 * it (`knowledge`) and `AskKnowledge` (also the `ask` page) answers questions
 * from it, citing the pages. `Assistant` (also the `ask` page) holds a
 * conversation: a prompt picked from the built-in one, the app's tasks and the
 * ones people wrote (`prompts` page), records attached as context
 * (`createAiServer({ context })`), refined with a click and used in the page.
 */
import { formatDate, formatNumber } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, useCan, useNavigateHref, usePersonName, useWebHost, webModule, type WebHost } from "@hakeee/module-host/web";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  Combobox,
  Input,
  renderInline,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from "@hakeee/ui";
import { useEffect, useRef, useState, type ReactNode, type SubmitEvent } from "react";
import {
  aiContract,
  type Answer,
  type AskKnowledgeProps,
  type AssistantProps,
  type ChatReply,
  type ContextRef,
  type DictateButtonProps,
  type DraftButtonProps,
  type Prompt,
  type Source,
} from "./contract.js";
import { aiStrings } from "./strings.js";

export { aiStrings } from "./strings.js";

const mod = webModule({ contract: aiContract, strings: aiStrings });
type T = ReturnType<typeof mod.useT>;

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError) {
    if (error.status === 409) return t("error.off");
    if (error.status === 503) return /busy/.test(error.message) ? t("error.busy") : t("error.unavailable");
    if (error.status === 504) return t("error.timeout");
    if (error.status === 403) return /no consent to AI/.test(error.message) ? t("noConsent") : t("error.forbidden");
    if (error.status === 400 && /consent/.test(error.message)) return t("error.consent");
  }
  return t("error.other");
}

/**
 * Reads a streamed answer from one of the module's routes, telling `onText`
 * the text so far as it's written. Null when the route isn't there (the app
 * serves the module elsewhere): the caller asks the RPC instead.
 */
async function streamed(host: WebHost, path: string, body: unknown, onText: (text: string) => void): Promise<{ text: string; headers: Headers } | null> {
  const response = await host.post(`/ai${path}`, body);
  if (response.status === 404) return null;
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ModuleRpcError(response.status, error.error ?? response.statusText);
  }
  let text = "";
  if (response.body) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += value;
      onText(text);
    }
  } else {
    text = await response.text();
    onText(text);
  }
  return { text: text.trim(), headers: response.headers };
}
const headerJson = <T,>(headers: Headers, name: string, fallback: T): T => {
  try {
    const raw = headers.get(name);
    return raw ? (JSON.parse(decodeURIComponent(raw)) as T) : fallback;
  } catch {
    return fallback;
  }
};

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
  const status = ai.queries.status.useQuery({});
  const [draft, setDraft] = useState<{
    enabled: boolean;
    allowCloud: boolean;
    disabledTasks: string[];
    disabledSources: string[];
    subjects: "optIn" | "optOut";
  } | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (!settings.data) return null;
  const current = draft ?? {
    enabled: settings.data.enabled,
    allowCloud: settings.data.allowCloud,
    disabledTasks: settings.data.disabledTasks,
    disabledSources: settings.data.disabledSources,
    subjects: settings.data.subjects,
  };
  const toggle = (list: readonly string[], id: string, on: boolean) => (on ? list.filter((x) => x !== id) : [...new Set([...list, id])]);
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
      {/* Only models on the organization's own server: nothing to allow. */}
      {(status.data?.cloudAvailable || settings.data.allowCloud) && (
        <div className="space-y-1">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              aria-label={t("allowCloud")}
              checked={current.allowCloud}
              disabled={!current.enabled}
              onCheckedChange={(v) => setDraft({ ...current, allowCloud: v === true })}
            />
            {t("allowCloud")}
          </label>
          <p className="pl-6 text-xs text-muted-foreground">{t("allowCloud.hint")}</p>
        </div>
      )}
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
      {status.data && (status.data.tasks.length > 0 || status.data.speech) && (
        <fieldset className="space-y-1" disabled={!current.enabled}>
          <legend className="text-sm font-medium">{t("where.title")}</legend>
          <p className="text-xs text-muted-foreground">{t("where.hint")}</p>
          {[...status.data.tasks, ...(status.data.speech ? [{ key: "dictation", label: t("where.dictation") }] : [])].map((task) => (
            <label key={task.key} className="flex items-center gap-2 text-sm">
              <Checkbox
                aria-label={task.label}
                checked={!current.disabledTasks.includes(task.key)}
                onCheckedChange={(v) => setDraft({ ...current, disabledTasks: toggle(current.disabledTasks, task.key, v === true) })}
              />
              {task.label}
            </label>
          ))}
        </fieldset>
      )}
      {status.data && status.data.sources.length > 0 && (
        <fieldset className="space-y-1" disabled={!current.enabled}>
          <legend className="text-sm font-medium">{t("sources.title")}</legend>
          <p className="text-xs text-muted-foreground">{t("sources.hint")}</p>
          <div className="grid gap-1 sm:grid-cols-2">
            {status.data.sources.map((source) => (
              <label key={`${source.kind}:${source.id}`} className="flex items-center gap-2 text-sm">
                <Checkbox
                  aria-label={source.id}
                  checked={!current.disabledSources.includes(source.id)}
                  onCheckedChange={(v) => setDraft({ ...current, disabledSources: toggle(current.disabledSources, source.id, v === true) })}
                />
                <span className="capitalize">{source.id}</span>
                <span className="text-xs text-muted-foreground">{t(`source.${source.kind}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {status.data && status.data.consentTypes.length > 0 && (
        <fieldset className="space-y-2" disabled={!current.enabled}>
          <legend className="text-sm font-medium">{t("subjects.title")}</legend>
          <p className="text-xs text-muted-foreground">{t("subjects.hint")}</p>
          {(["optIn", "optOut"] as const).map((mode) => (
            <label key={mode} className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name="ai-subjects"
                className="mt-1"
                checked={current.subjects === mode}
                onChange={() => setDraft({ ...current, subjects: mode })}
              />
              <span>
                {t(`subjects.${mode}`)}
                <span className="block text-xs text-muted-foreground">{t(`subjects.${mode}.hint`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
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
export function DraftButton({ task, facts, material, instruction, knowledge, onDraft, label, language: writeIn, about }: DraftButtonProps) {
  const t = mod.useT();
  const pageLanguage = useLanguage();
  const language = writeIn ?? pageLanguage;
  const ai = mod.useModule(aiContract);
  const host = useWebHost();
  const status = ai.queries.status.useQuery({});
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState<string | null>(null);
  const [used, setUsed] = useState<readonly Source[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const consent = ai.queries.consent.useQuery({ refs: [...(about ?? [])] }, { enabled: !!about?.length });
  if (!status.data?.enabled || !status.data.provider || !status.data.tasks.some((x) => x.key === task && x.enabled)) return null;
  // Someone it's about hasn't agreed: the button says so instead of drafting.
  if (consent.data?.some((c) => !c.allowed))
    return (
      <Button type="button" size="sm" variant="secondary" disabled title={t("noConsent")}>
        {label ?? t("draft")} · {t("noConsent")}
      </Button>
    );
  const spec = knowledge && status.data.knowledge ? (knowledge === true ? {} : knowledge) : undefined;

  const draft = async () => {
    setBusy(true);
    setProblem(null);
    setModel(null);
    setUsed([]);
    try {
      const input = {
        task,
        language,
        ...(facts ? { facts: { ...facts } } : {}),
        ...(material ? { material: [...material] } : {}),
        ...(instruction ? { instruction } : {}),
        ...(about?.length ? { about: [...about] } : {}),
        ...(spec
          ? {
              knowledge: {
                ...(spec.query ? { query: spec.query } : {}),
                ...(spec.tags ? { tags: [...spec.tags] } : {}),
                ...(spec.refs ? { refs: [...spec.refs] } : {}),
              },
            }
          : {}),
      };
      // The draft appears in the editor as it's written; the RPC answers in one go where the route isn't served.
      const live = await streamed(host, "/stream", input, (text) => onDraft(text, []));
      const result = live
        ? { text: live.text, sources: headerJson<Source[]>(live.headers, "x-ai-sources", []), model: status.data?.provider?.model ?? "" }
        : await ai.commands.draft.call(input);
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

// --- speaking instead of typing --------------------------------------------------------

/** The dictation socket's address: the module's route on the page's host, ws:// or wss://. */
const socketUrl = (host: WebHost, path: string) => new URL(host.url(path), location.href).href.replace(/^http/, "ws");

/**
 * Speak instead of typing: a press opens the mic and the module's dictation socket; each sentence, once it's
 * recognised, goes to `onText`; a second press stops. Nothing while AI is off, dictation is switched off or the
 * app has no speech model. The browser asks for the mic the first time.
 */
export function DictateButton({ onText, language: spoken, label }: DictateButtonProps) {
  const t = mod.useT();
  const pageLanguage = useLanguage();
  const language = spoken ?? pageLanguage;
  const ai = mod.useModule(aiContract);
  const host = useWebHost();
  const status = ai.queries.status.useQuery({});
  const [state, setState] = useState<"idle" | "starting" | "listening" | "hearing" | "writing">("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const deliver = useRef(onText);
  deliver.current = onText;
  // Leaving the page stops the mic.
  useEffect(() => () => stop.current?.(), []);
  if (!status.data?.enabled || !status.data.speech?.enabled) return null;

  const start = async () => {
    setProblem(null);
    setState("starting");
    try {
      // Loaded on the first press: the audio code stays out of pages nobody dictates on.
      const { Micdrop } = await import("@micdrop/web");
      const onMessage = (item: { role?: string; content?: unknown }) => {
        if (item.role === "user" && typeof item.content === "string" && item.content.trim()) deliver.current(item.content.trim());
      };
      const onState = (s: { activity: string }) =>
        setState(s.activity === "userSpeaking" ? "hearing" : s.activity === "processing" ? "writing" : s.activity === "listening" ? "listening" : "starting");
      const onError = () => {
        setProblem(t("dictate.failed"));
        stop.current?.();
      };
      Micdrop.on("Message", onMessage as never);
      Micdrop.on("StateChange", onState as never);
      Micdrop.on("Error", onError);
      stop.current = () => {
        Micdrop.off("Message", onMessage as never);
        Micdrop.off("StateChange", onState as never);
        Micdrop.off("Error", onError);
        stop.current = null;
        void Micdrop.stop();
        setState("idle");
      };
      await Micdrop.start({ url: socketUrl(host, `/ai/dictate?language=${encodeURIComponent(language)}`), vad: "volume" });
    } catch (error) {
      stop.current?.();
      setState("idle");
      setProblem(error instanceof Error && /permission|denied|notallowed/i.test(`${error.name} ${error.message}`) ? t("dictate.noMic") : t("dictate.failed"));
    }
  };

  const on = state !== "idle";
  return (
    <span className="inline-flex flex-col gap-1">
      <Button
        type="button"
        size="sm"
        variant={on ? "default" : "secondary"}
        aria-pressed={on}
        onClick={() => (on ? stop.current?.() : void start())}
        title={on ? t("dictate.stop") : t("dictate.hint")}
      >
        <span aria-hidden className={state === "hearing" ? "animate-pulse" : ""}>
          🎙
        </span>{" "}
        {on ? t(`dictate.${state}`) : (label ?? t("dictate"))}
      </Button>
      {problem && <span className="text-xs text-destructive">{problem}</span>}
    </span>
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
            <li
              key={`${source.ref}-${i}`}
              className={numbered ? "flex gap-1.5" : "inline after:content-[',_'] last:after:content-none"}
              data-source={source.ref}
            >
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
        // A [n] with no passage n behind it (models cite records too) means nothing: left out.
        if (n && !source) return null;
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
        <h1 className="text-2xl font-semibold">{t("assistant.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("assistant.intro")}</p>
      </header>
      {status.data && !(status.data.enabled && status.data.provider) && (
        <p className="text-sm text-muted-foreground">{!status.data.enabled ? t("status.off") : t("status.none")}</p>
      )}
      <Assistant />
    </main>
  );
}

// --- assistant -------------------------------------------------------------------------

const selectClass = "h-9 rounded-md border border-input bg-background px-2 text-sm";
const REFINEMENTS = ["shorter", "longer", "formal", "friendly", "simple"] as const;

interface Turn {
  role: "user" | "assistant";
  content: string;
  reply?: ChatReply;
}

/** A link to one of this module's pages, if the app shows it. */
function usePageHref(page: "prompts" | "settings") {
  const host = useWebHost();
  const route = host.routes.find((r) => r.page.contractId === "ai" && r.page.name === page);
  return route ? host.href(route.page, {} as never) : undefined;
}

/** Records attached to a conversation: from the props (titled by their sources), or found by name. */
function ContextPicker({ attached, onChange }: { attached: readonly ContextRef[]; onChange: (refs: ContextRef[]) => void }) {
  const t = mod.useT();
  const language = useLanguage();
  const ai = mod.useModule(aiContract);
  const [query, setQuery] = useState("");
  const found = ai.queries.findContext.useQuery({ query: query.trim(), language }, { enabled: query.trim().length > 0 });
  const options = (found.data ?? []).filter((f) => !attached.some((a) => a.ref === f.ref)).map((f) => ({ value: f.ref, label: f.title }));
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("assistant.about")}>
      <span className="text-xs text-muted-foreground">{t("assistant.about")}</span>
      {attached.map((c) => (
        <Badge key={c.ref} variant="secondary" className="gap-1" data-context={c.ref}>
          {c.title}
          <button
            type="button"
            className="ml-0.5 opacity-60 hover:opacity-100"
            aria-label={t("assistant.removeContext", { title: c.title })}
            onClick={() => onChange(attached.filter((a) => a.ref !== c.ref))}
          >
            ×
          </button>
        </Badge>
      ))}
      <Combobox
        className="w-56"
        aria-label={t("assistant.addContext")}
        placeholder={t("assistant.addContext")}
        value={null}
        query={query}
        onQueryChange={setQuery}
        options={options}
        loading={found.isFetching}
        emptyText={t("assistant.noContext")}
        onChange={(option) => {
          const pick = option && found.data?.find((f) => f.ref === option.value);
          if (pick) onChange([...attached, pick]);
          setQuery("");
        }}
      />
    </div>
  );
}

/** One of the assistant's answers: cited text, the pages and records it used, and what to do with it. */
function Reply({
  turn,
  last,
  busy,
  onRefine,
  onUse,
}: {
  turn: Turn & { reply: ChatReply };
  last: boolean;
  busy: boolean;
  onRefine: (ask: string) => void;
  onUse?: (text: string) => void;
}) {
  const t = mod.useT();
  const [copied, setCopied] = useState(false);
  const { reply } = turn;
  const copy = async () => {
    await navigator.clipboard?.writeText(reply.text);
    setCopied(true);
  };
  return (
    <div className="space-y-2 rounded-lg border bg-card p-3" data-reply>
      {reply.general && (
        <p className="rounded-md bg-warning/15 px-2 py-1 text-xs font-medium" data-general>
          {t("ask.general")}
        </p>
      )}
      {!!reply.withheld?.length && (
        <p className="rounded-md bg-muted px-2 py-1 text-xs" data-withheld>
          {t("withheld", { refs: reply.withheld.join(", ") })}
        </p>
      )}
      <Cited text={reply.text} sources={reply.sources} />
      {reply.sources.length > 0 && <Sources label={t("ask.sources")} sources={reply.sources} numbered />}
      <p className="text-xs text-muted-foreground">{t("assistant.check", { model: reply.model ?? "" })}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        {onUse && (
          <Button type="button" size="sm" onClick={() => onUse(reply.text)}>
            {t("assistant.use")}
          </Button>
        )}
        <Button type="button" size="sm" variant="secondary" onClick={() => void copy()}>
          {copied ? t("assistant.copied") : t("assistant.copy")}
        </Button>
        {last && (
          <>
            <span className="ml-2 text-xs text-muted-foreground">{t("assistant.refine")}</span>
            {REFINEMENTS.map((r) => (
              <Button key={r} type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onRefine(t(`refine.${r}.ask`))}>
                {t(`refine.${r}`)}
              </Button>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * A conversation with the AI: pick the instructions (a prompt), attach who or
 * what it's about, choose whether to draw on the knowledge base, ask, then
 * refine the answer ("shorter") and copy or use it. Nothing while AI is off or
 * no model is available.
 */
export function Assistant({ context, prompt, tags, onUse, title, save = true }: AssistantProps) {
  const t = mod.useT();
  const language = useLanguage();
  const ai = mod.useModule(aiContract);
  const host = useWebHost();
  const status = ai.queries.status.useQuery({});
  const prompts = ai.queries.prompts.useQuery({ language });
  const initial = context ? [...context] : [];
  const named = ai.queries.findContext.useQuery({ refs: initial, language }, { enabled: initial.length > 0 && !!status.data?.context });
  const [attached, setAttached] = useState<ContextRef[] | null>(null);
  const [key, setKey] = useState(prompt ?? "assistant");
  const [knowledgeOn, setKnowledgeOn] = useState<boolean | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  /** The answer as it's being written. */
  const [writing, setWriting] = useState<string | null>(null);
  /** The kept conversation these turns belong to. */
  const [conversationId, setConversationId] = useState<number | null>(null);
  const earlier = ai.queries.conversations.useQuery({}, { enabled: save });
  const [problem, setProblem] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const promptsHref = usePageHref("prompts");
  const navigate = useNavigateHref();
  useEffect(() => end.current?.scrollIntoView?.({ block: "nearest" }), [turns.length]);
  if (!status.data?.enabled || !status.data.provider) return null;

  // Attached records: the props' until someone changes them, titled once their sources answer.
  const about = attached ?? initial.map((ref) => named.data?.find((n) => n.ref === ref) ?? { ref, title: ref, link: null });
  const list = prompts.data ?? [];
  const chosen: Prompt | undefined = list.find((p) => p.key === key);
  const useKnowledge = status.data.knowledge && (knowledgeOn ?? chosen?.knowledge ?? false);

  const send = async (content: string) => {
    const text = content.trim();
    if (!text || busy) return;
    const next: Turn[] = [...turns, { role: "user", content: text }];
    setTurns(next);
    setMessage("");
    setBusy(true);
    setProblem(null);
    try {
      const input = {
        prompt: key,
        language,
        messages: next.map(({ role, content }) => ({ role, content })),
        ...(about.length ? { context: about.map((c) => c.ref) } : {}),
        ...(status.data?.knowledge ? { knowledge: { enabled: useKnowledge, ...(tags ? { tags: [...tags] } : {}) } } : {}),
        ...(conversationId !== null ? { conversationId } : save ? { save: true } : {}),
      };
      const started = Date.now();
      const live = await streamed(host, "/chat/stream", input, setWriting);
      const provider = status.data?.provider;
      const reply: ChatReply = live
        ? {
            text: live.text,
            provider: provider?.id ?? "",
            model: provider?.model ?? "",
            kind: provider?.kind ?? "local",
            ms: Date.now() - started,
            ...headerJson<Pick<ChatReply, "sources" | "general" | "context">>(live.headers, "x-ai-turn", { sources: [], general: false, context: [] }),
          }
        : await ai.commands.chat.call(input);
      setTurns([...next, { role: "assistant", content: reply.text, reply }]);
      if (reply.conversationId) {
        setConversationId(reply.conversationId);
        void ai.queries.conversations.invalidate();
      }
    } catch (error) {
      // The message comes back to the box, to send again.
      setTurns(turns);
      setMessage(text);
      setProblem(problemText(t, error));
    } finally {
      setBusy(false);
      setWriting(null);
    }
  };
  const lastReply = turns.findLastIndex((x) => x.role === "assistant");
  const reset = () => (setTurns([]), setProblem(null), setConversationId(null));
  /** Opens a kept conversation: its turns, instructions and records, carried on from there. */
  const reopen = async (id: number) => {
    const c = await ai.queries.conversation.fetch({ id });
    setTurns(
      c.messages.map((m) => (m.reply ? { role: m.role, content: m.content, reply: { ...m.reply, text: m.content } } : { role: m.role, content: m.content })),
    );
    setKey(c.prompt);
    setKnowledgeOn(null);
    const named = c.messages.flatMap((m) => m.reply?.context ?? []);
    setAttached(c.context.map((ref) => named.find((n) => n.ref === ref) ?? { ref, title: ref, link: null }));
    setConversationId(c.id);
    setProblem(null);
  };
  const remove = async () => {
    if (conversationId === null) return;
    await ai.commands.removeConversation.call({ id: conversationId });
    await ai.queries.conversations.invalidate();
    reset();
  };

  return (
    <section className="space-y-3" aria-label={title ?? t("assistant.title")}>
      {title && <h2 className="text-lg font-semibold">{title}</h2>}
      <div className="space-y-2 rounded-lg border p-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm">
            <span className="text-xs text-muted-foreground">{t("assistant.prompt")}</span>
            <select className={selectClass} aria-label={t("assistant.prompt")} value={key} onChange={(e) => (setKey(e.target.value), setKnowledgeOn(null))}>
              {!chosen && <option value={key}>{key === "assistant" ? t("assistant.title") : key}</option>}
              {list.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {promptsHref && (
            <a href={promptsHref} onClick={navigate(promptsHref)} className="text-xs text-muted-foreground underline-offset-4 hover:underline">
              {t("assistant.managePrompts")}
            </a>
          )}
          {status.data.knowledge && (
            <label className="ml-auto flex items-center gap-2 text-sm">
              <Checkbox aria-label={t("assistant.knowledge")} checked={useKnowledge} onCheckedChange={(v) => setKnowledgeOn(v === true)} />
              {t("assistant.knowledge")}
            </label>
          )}
        </div>
        {chosen?.description && <p className="text-xs text-muted-foreground">{chosen.description}</p>}
        {status.data.context && <ContextPicker attached={about} onChange={setAttached} />}
        {save && (!!earlier.data?.length || conversationId !== null) && (
          <div className="flex flex-wrap items-center gap-2">
            {!!earlier.data?.length && (
              <select
                className={selectClass}
                aria-label={t("assistant.earlier")}
                value={conversationId ?? ""}
                disabled={busy}
                onChange={(e) => e.target.value && void reopen(Number(e.target.value))}
              >
                <option value="">{t("assistant.earlier")}</option>
                {earlier.data.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title} · {formatDate(c.updatedAt.slice(0, 10), language)}
                  </option>
                ))}
              </select>
            )}
            {conversationId !== null && (
              <>
                <span className="text-xs text-muted-foreground">{t("assistant.kept")}</span>
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void remove()}>
                  {t("assistant.remove")}
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      {turns.length > 0 && (
        <ol className="space-y-3" aria-label={t("assistant.conversation")}>
          {turns.map((turn, i) => (
            <li key={i} data-turn={turn.role}>
              {turn.reply ? (
                <Reply turn={turn as Turn & { reply: ChatReply }} last={i === lastReply} busy={busy} onRefine={(ask) => void send(ask)} onUse={onUse} />
              ) : (
                <p className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-lg bg-muted px-3 py-2 text-sm">{turn.content}</p>
              )}
            </li>
          ))}
        </ol>
      )}
      {busy &&
        (writing ? (
          <p className="max-w-[85%] whitespace-pre-wrap rounded-lg border px-3 py-2 text-sm" aria-live="polite" data-writing>
            {writing}
          </p>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {t("ask.thinking")}
          </p>
        ))}
      {problem && <Problem>{problem}</Problem>}
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send(message);
        }}
      >
        <Textarea
          aria-label={t("assistant.message")}
          placeholder={turns.length ? t("assistant.placeholderMore") : t("assistant.placeholder")}
          rows={2}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={busy || !message.trim()}>
            {t("assistant.send")}
          </Button>
          {turns.length > 0 && (
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={reset}>
              {t("assistant.new")}
            </Button>
          )}
        </div>
      </form>
      <div ref={end} />
    </section>
  );
}

// --- prompts ---------------------------------------------------------------------------

interface PromptForm {
  id?: number;
  name: string;
  description: string;
  system: string;
  scope: "org" | "mine";
  knowledge: boolean;
  tags: string;
}

function PromptEditor({ initial, manager, knowledgeBase, onDone }: { initial: PromptForm; manager: boolean; knowledgeBase: boolean; onDone: () => void }) {
  const t = mod.useT();
  const ai = mod.useModule(aiContract);
  const [form, setForm] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<PromptForm>) => setForm({ ...form, ...patch });
  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      const tags = form.tags
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      await ai.commands.savePrompt.call({
        ...(form.id !== undefined ? { id: form.id } : {}),
        name: form.name,
        description: form.description,
        system: form.system,
        scope: form.scope,
        knowledge: form.knowledge,
        tags,
      });
      await ai.queries.prompts.invalidate();
      onDone();
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };
  return (
    <form className="space-y-3 rounded-lg border p-4" aria-label={form.id === undefined ? t("prompts.new") : t("prompts.edit")} onSubmit={(e) => void save(e)}>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">{t("prompts.name")}</span>
        <Input required maxLength={80} value={form.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">{t("prompts.description")}</span>
        <Input maxLength={300} value={form.description} onChange={(e) => set({ description: e.target.value })} />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">{t("prompts.system")}</span>
        <Textarea
          required
          rows={6}
          maxLength={4000}
          placeholder={t("prompts.systemHint")}
          value={form.system}
          onChange={(e) => set({ system: e.target.value })}
        />
      </label>
      {manager && (
        <fieldset className="space-y-1 text-sm">
          <legend className="font-medium">{t("prompts.scope")}</legend>
          {(["mine", "org"] as const).map((scope) => (
            <label key={scope} className="flex items-center gap-2">
              <input type="radio" name="scope" checked={form.scope === scope} onChange={() => set({ scope })} />
              {t(`prompts.scope.${scope}`)}
            </label>
          ))}
        </fieldset>
      )}
      {knowledgeBase && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox aria-label={t("prompts.knowledge")} checked={form.knowledge} onCheckedChange={(v) => set({ knowledge: v === true })} />
            {t("prompts.knowledge")}
          </label>
          {form.knowledge && (
            <label className="block space-y-1 text-sm">
              <span className="text-muted-foreground">{t("prompts.tags")}</span>
              <Input value={form.tags} onChange={(e) => set({ tags: e.target.value })} />
            </label>
          )}
        </div>
      )}
      <Problem>{problem}</Problem>
      <div className="flex gap-2">
        <Button type="submit">{t("save")}</Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          {t("prompts.cancel")}
        </Button>
      </div>
    </form>
  );
}

function PromptsPage() {
  const t = mod.useT();
  const language = useLanguage();
  const ai = mod.useModule(aiContract);
  const status = ai.queries.status.useQuery({});
  const prompts = ai.queries.prompts.useQuery({ language });
  const manager = useCan("ai:manage");
  const [editing, setEditing] = useState<PromptForm | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = async (p: Prompt) => {
    setProblem(null);
    try {
      await ai.commands.removePrompt.call({ id: Number(p.key.slice("prompt:".length)) });
      await ai.queries.prompts.invalidate();
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };
  const groups = (["builtin", "app", "org", "mine"] as const)
    .map((scope) => ({ scope, items: (prompts.data ?? []).filter((p) => p.scope === scope) }))
    .filter((g) => g.items.length);
  const blank: PromptForm = { name: "", description: "", system: "", scope: "mine", knowledge: false, tags: "" };

  return (
    <main className="max-w-3xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("prompts.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("prompts.intro")}</p>
      </header>
      {editing ? (
        <PromptEditor key={editing.id ?? "new"} initial={editing} manager={manager} knowledgeBase={!!status.data?.knowledge} onDone={() => setEditing(null)} />
      ) : (
        <Button onClick={() => setEditing(blank)}>{t("prompts.new")}</Button>
      )}
      <Problem>{problem}</Problem>
      {prompts.isPending && <p className="text-sm text-muted-foreground">{t("loading")}</p>}
      {groups.map((g) => (
        <section key={g.scope} className="space-y-2" aria-label={t(`prompts.${g.scope}`)}>
          <h2 className="text-sm font-semibold text-muted-foreground">{t(`prompts.${g.scope}`)}</h2>
          <ul className="divide-y rounded-lg border">
            {g.items.map((p) => (
              <li key={p.key} className="flex items-start gap-3 p-3" data-prompt={p.key}>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-medium">{p.name}</p>
                  {p.description && <p className="text-xs text-muted-foreground">{p.description}</p>}
                  {p.system && <p className="line-clamp-2 whitespace-pre-wrap text-xs text-muted-foreground">{p.system}</p>}
                  {p.knowledge && (
                    <p className="text-xs text-muted-foreground">
                      {p.tags.length ? t("prompts.knowledgeTags", { tags: p.tags.join(", ") }) : t("prompts.knowledgeOn")}
                    </p>
                  )}
                </div>
                {p.editable && (
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setEditing({
                          id: Number(p.key.slice("prompt:".length)),
                          name: p.name,
                          description: p.description,
                          system: p.system ?? "",
                          scope: p.scope === "org" ? "org" : "mine",
                          knowledge: p.knowledge,
                          tags: p.tags.join(", "),
                        })
                      }
                    >
                      {t("prompts.edit")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void remove(p)}>
                      {t("prompts.remove")}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}

/** The AI web module: the settings, assistant (ask) and prompts pages, nav entries, `DraftButton`, `AskKnowledge` and `Assistant`. */
export const aiWeb = mod.define({
  pages: { settings: SettingsPage, ask: AskPage, prompts: PromptsPage },
  components: { DraftButton, DictateButton, AskKnowledge, Assistant },
  nav: [
    { label: (t) => t("ask.nav"), to: aiContract.pages.ask, order: 61 },
    { label: (t) => t("nav"), to: aiContract.pages.settings, order: 85 },
  ],
});
export default aiWeb;
