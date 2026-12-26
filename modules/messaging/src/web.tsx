/**
 * The messaging web part: the outbox page, the templates page, and
 * `MessageHistory` for a record's page (a client's emails). Install
 * `messagingWeb` with the app's web modules; others show the history through
 * the contract:
 *
 * ```tsx
 * <mod.Component of={messagingContract.components.MessageHistory} about={`client:${id}`} />
 * ```
 */
import { formatDateTime, languages as languageInfo } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, PersonName, useCan, webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Badge, Button, Field, Input, StatusBadge, Textarea, type StatusTone } from "@hakeee/ui";
import { useRef, useState, type ReactNode, type SubmitEvent } from "react";
import { messagingContract, type Message, type MessageHistoryProps, type MessageStatus, type MessageTemplate } from "./contract.js";
import { messagingStrings } from "./strings.js";

export { messagingStrings } from "./strings.js";

const mod = webModule({ contract: messagingContract, strings: messagingStrings });
type T = ReturnType<typeof mod.useT>;

const STATUSES: readonly MessageStatus[] = ["queued", "sent", "failed", "held"];
const TONES: Record<MessageStatus, StatusTone> = { queued: "busy", sent: "ok", failed: "error", held: "warn" };
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError) {
    if (error.status === 400 && /subject/.test(error.message)) return t("error.secretInSubject");
    if (error.status === 409) return /mail server/.test(error.message) ? t("error.notConfigured") : t("error.already");
    if (error.status === 404) return t("error.notFound");
    if (error.status === 403) return t("error.forbidden");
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
  const messaging = mod.useModule(messagingContract);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async <R,>(action: () => Promise<R>): Promise<R | undefined> => {
    setProblem(null);
    try {
      return await action();
    } catch (error) {
      setProblem(problemText(t, error));
      return undefined;
    } finally {
      await messaging.invalidateAll();
    }
  };
  return { run, problem };
}

// --- messages -------------------------------------------------------------------------

function MessageList({ messages, emptyText }: { messages: readonly Message[]; emptyText: string }) {
  const { run, problem } = useRunner();
  return (
    <>
      <Problem>{problem}</Problem>
      {messages.length === 0 ? (
        <p className="text-sm text-muted-foreground">{emptyText}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {messages.map((m) => (
            <MessageItem key={m.id} message={m} run={run} />
          ))}
        </ul>
      )}
    </>
  );
}

function MessageItem({ message: m, run }: { message: Message; run: ReturnType<typeof useRunner>["run"] }) {
  const t = mod.useT();
  const language = useLanguage();
  const messaging = mod.useModule(messagingContract);
  const mayRetry = useCan("messaging:retry");
  const [open, setOpen] = useState(false);
  const when = (iso: string) => formatDateTime(iso, language, timeZone());
  return (
    <li className="space-y-1 p-3 text-sm" data-message={m.id}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusBadge tone={TONES[m.status]}>{t(`status.${m.status}`)}</StatusBadge>
        <span className="font-medium">{m.subject}</span>
        <span className="text-muted-foreground">{t("to", { to: m.toName ? `${m.toName} <${m.to}>` : m.to })}</span>
        <span className="ml-auto flex gap-1">
          {mayRetry && (m.status === "failed" || m.status === "held") && (
            <Button size="sm" variant="secondary" onClick={() => void run(() => messaging.commands.retry.call({ id: m.id }))}>
              {t("retry")}
            </Button>
          )}
          <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t("hide") : t("show")}
          </Button>
        </span>
      </div>
      <p className="text-muted-foreground">
        {m.sentAt ? t("sentAt", { date: when(m.sentAt) }) : t("createdAt", { date: when(m.createdAt) })}
        {m.createdBy !== null && (
          <>
            {" · "}
            {t("by")} <PersonName id={m.createdBy} you={t("you")} />
          </>
        )}
        {m.attempts > 1 && ` · ${t.plural("attempts", m.attempts)}`}
      </p>
      {m.error && m.status !== "sent" && <p className="text-destructive">{t("error", { error: m.error })}</p>}
      {open && (
        <div className="space-y-2 rounded-md bg-muted p-3">
          <p className="whitespace-pre-line">{m.text}</p>
          {m.attachments.length > 0 && <p className="text-muted-foreground">{t("attachments", { names: m.attachments.join(", ") })}</p>}
        </div>
      )}
    </li>
  );
}

function OutboxPage() {
  const t = mod.useT();
  const messaging = mod.useModule(messagingContract);
  const [status, setStatus] = useState<MessageStatus | undefined>(undefined);
  const info = messaging.queries.status.useQuery({});
  const messages = messaging.queries.messages.useQuery(status ? { status } : {});

  return (
    <main className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        {info.data?.from && <p className="text-sm text-muted-foreground">{t("from", { from: info.data.from })}</p>}
      </header>
      {info.data && !info.data.configured && (
        <Alert>
          <AlertDescription>{t("notConfigured")}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-1" role="group" aria-label={t("filter")}>
        {[undefined, ...STATUSES].map((s) => (
          <Button key={s ?? "all"} size="sm" variant={status === s ? "default" : "secondary"} aria-pressed={status === s} onClick={() => setStatus(s)}>
            {s ? t(`status.${s}`) : t("all")}
          </Button>
        ))}
      </div>
      {messages.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : messages.isError ? (
        <Problem>{problemText(t, messages.error)}</Problem>
      ) : (
        <MessageList messages={messages.data} emptyText={status ? t("emptyFiltered") : t("empty")} />
      )}
    </main>
  );
}

/** The emails about one person or record, newest first. */
export function MessageHistory({ about, ref, title, limit = 50 }: MessageHistoryProps) {
  const t = mod.useT();
  const messaging = mod.useModule(messagingContract);
  const messages = messaging.queries.messages.useQuery({ ...(about ? { about } : {}), ...(ref ? { ref } : {}), limit }, { enabled: !!(about || ref) });
  return (
    <section className="space-y-3" aria-label={title ?? t("historyTitle")}>
      <h2 className="text-lg font-semibold">{title ?? t("historyTitle")}</h2>
      {messages.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : messages.isError ? (
        <Problem>{problemText(t, messages.error)}</Problem>
      ) : (
        <MessageList messages={messages.data} emptyText={t("empty")} />
      )}
    </section>
  );
}

// --- templates ------------------------------------------------------------------------

function TemplatesPage() {
  const t = mod.useT();
  const messaging = mod.useModule(messagingContract);
  const templates = messaging.queries.templates.useQuery({});
  const language = useLanguage();
  const all = templates.data ?? [];
  const keys = [...new Map(all.map((tpl) => [tpl.key, tpl.label])).entries()];
  const [key, setKey] = useState<string | undefined>(undefined);
  const [lang, setLang] = useState<string | undefined>(undefined);
  const chosenKey = key ?? keys[0]?.[0];
  const langs = all.filter((tpl) => tpl.key === chosenKey).map((tpl) => tpl.language);
  const chosenLang = lang && langs.includes(lang) ? lang : langs.includes(language) ? language : langs[0];
  const template = all.find((tpl) => tpl.key === chosenKey && tpl.language === chosenLang);

  return (
    <main className="space-y-6">
      <h1 className="text-2xl font-semibold">{t("templatesTitle")}</h1>
      {templates.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : templates.isError ? (
        <Problem>{problemText(t, templates.error)}</Problem>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-4">
            <Field label={t("template")}>
              <select className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={chosenKey} onChange={(e) => setKey(e.target.value)}>
                {keys.map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <div className="flex gap-1" role="group" aria-label={t("language")}>
              {languageInfo(langs).map((info) => (
                <Button
                  key={info.code}
                  size="sm"
                  variant={info.code === chosenLang ? "default" : "secondary"}
                  aria-pressed={info.code === chosenLang}
                  onClick={() => setLang(info.code)}
                >
                  {info.name}
                </Button>
              ))}
            </div>
          </div>
          {template && <TemplateEditor key={`${template.key}/${template.language}`} template={template} />}
        </>
      )}
    </main>
  );
}

function TemplateEditor({ template }: { template: MessageTemplate }) {
  const t = mod.useT();
  const messaging = mod.useModule(messagingContract);
  const manage = useCan("messaging:manage");
  const mayEdit = useCan("messaging:saveTemplate") && manage;
  const mayReset = useCan("messaging:resetTemplate") && manage;
  const { run, problem } = useRunner();
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.body);
  const [saved, setSaved] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const insert = (placeholder: string) => {
    const token = `{${placeholder}}`;
    const el = bodyRef.current;
    const at = el && el.selectionStart !== null && document.activeElement === el ? el.selectionStart : body.length;
    setBody(body.slice(0, at) + token + body.slice(at));
  };
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setSaved(false);
    if (await run(() => messaging.commands.saveTemplate.call({ key: template.key, language: template.language, subject: subject.trim(), body: body.trim() })))
      setSaved(true);
  };

  return (
    <form className="space-y-4" aria-label={template.label} onSubmit={(e) => void submit(e)}>
      <Badge variant={template.custom ? "secondary" : "outline"}>{template.custom ? t("custom") : t("builtIn")}</Badge>
      <Field label={t("subject")}>
        <Input value={subject} maxLength={200} readOnly={!mayEdit} onChange={(e) => setSubject(e.target.value)} />
      </Field>
      <Field label={t("body")}>
        <Textarea ref={bodyRef} rows={10} value={body} maxLength={10_000} readOnly={!mayEdit} onChange={(e) => setBody(e.target.value)} />
      </Field>
      {mayEdit && template.placeholders.length > 0 && (
        <div className="space-y-1">
          <p className="text-sm font-medium">{t("placeholders")}</p>
          <p className="text-xs text-muted-foreground">{t("placeholders.hint")}</p>
          <div className="flex flex-wrap gap-1">
            {template.placeholders.map((p) => (
              <Button
                key={p}
                type="button"
                size="sm"
                variant="secondary"
                className="font-mono"
                aria-label={t("insertPlaceholder", { placeholder: `{${p}}` })}
                onClick={() => insert(p)}
              >
                {`{${p}}`}
              </Button>
            ))}
          </div>
        </div>
      )}
      <Problem>{problem}</Problem>
      {mayEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={!subject.trim() || !body.trim()}>
            {t("save")}
          </Button>
          {template.custom && mayReset && (
            <Button
              type="button"
              variant="ghost"
              onClick={async () => {
                const builtIn = await run(() => messaging.commands.resetTemplate.call({ key: template.key, language: template.language }));
                if (builtIn) {
                  setSubject(builtIn.subject);
                  setBody(builtIn.body);
                  setSaved(false);
                }
              }}
            >
              {t("reset")}
            </Button>
          )}
          {saved && (
            <span role="status" className="text-sm text-muted-foreground">
              {t("saved")}
            </span>
          )}
        </div>
      )}
    </form>
  );
}

/** The messaging web module: the outbox and templates pages, nav entries and `MessageHistory`. */
export const messagingWeb = mod.define({
  pages: { outbox: OutboxPage, templates: TemplatesPage },
  components: { MessageHistory },
  nav: [
    { label: (t) => t("nav"), to: messagingContract.pages.outbox, order: 70 },
    { label: (t) => t("nav.templates"), to: messagingContract.pages.templates, order: 71 },
  ],
});
export default messagingWeb;
