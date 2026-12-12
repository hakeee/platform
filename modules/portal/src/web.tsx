/**
 * The portal's web parts:
 *
 * - `PortalAccess`, for staff on a client's page (through the contract:
 *   `<mod.Component of={portalContract.components.PortalAccess} subject="client:4" />`):
 *   email a link, see the client's sessions, end them.
 * - `PortalApp`, the client's portal itself: a page of its own, outside the
 *   staff app and its login, talking only to the portal's public routes.
 *   Mount it where `createPortalServer({ url })` points:
 *
 * ```tsx
 * <LanguageProvider language="cs"><PortalApp baseUrl="/p/portal" /></LanguageProvider>
 * ```
 */
import { formatDate, formatDateTime } from "@hakeee/i18n";
import { useLanguage, useT } from "@hakeee/i18n/react";
import { ModuleRpcError, useCan, webModule } from "@hakeee/module-host/web";
import { checkAnswers, type FormField } from "@hakeee/module-kit/forms";
import { Alert, AlertDescription, Button, FormFields, type FormValues } from "@hakeee/ui";
import { useEffect, useState, type ReactNode } from "react";
import { portalContract, type PortalAccessProps } from "./contract.js";
import { portalStrings } from "./strings.js";

export { portalStrings } from "./strings.js";

const mod = webModule({ contract: portalContract, strings: portalStrings });
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function Problem({ children }: { children: ReactNode }) {
  return children ? (
    <Alert variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  ) : null;
}

// --- staff: on a client's page ------------------------------------------------------------

function PortalAccess({ subject, title }: PortalAccessProps) {
  const t = mod.useT();
  const language = useLanguage();
  const portal = mod.useModule(portalContract);
  const access = portal.queries.access.useQuery({ subject });
  const mayInvite = useCan("portal:invite");
  const mayRevoke = useCan("portal:revoke");
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const when = (iso: string) => formatDateTime(iso, language, zone());

  const problemText = (error: unknown) => {
    if (error instanceof ModuleRpcError) {
      if (error.status === 403) return t("error.forbidden");
      if (error.status === 404) return t("error.notFound");
      if (error.status === 409) return t("error.noEmail");
      if (error.status === 429) return t("error.tooMany");
    }
    return t("error.other");
  };
  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      setNotice(await action());
    } catch (error) {
      setProblem(problemText(error));
    } finally {
      setBusy(false);
      setConfirming(false);
      await portal.invalidateAll();
    }
  };

  return (
    <section className="space-y-3" aria-label={title ?? t("title")}>
      {title && <h2 className="text-lg font-semibold">{title}</h2>}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <div className="flex flex-wrap items-center gap-2">
        {mayInvite && (
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const r = await portal.commands.invite.call({ subject, language });
                return t("sent", { email: r.sentTo, time: when(r.expiresAt) });
              })
            }
          >
            {t("invite")}
          </Button>
        )}
        {mayRevoke &&
          (access.data?.sessions.length || access.data?.links.some((l) => !l.usedAt && Date.parse(l.expiresAt) > Date.now())) &&
          (confirming ? (
            <span className="flex flex-wrap items-center gap-2 text-sm">
              {t("confirmRevoke")}
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await portal.commands.revoke.call({ subject });
                    return t("revoked");
                  })
                }
              >
                {t("confirmYes")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                {t("cancel")}
              </Button>
            </span>
          ) : (
            <Button variant="ghost" onClick={() => setConfirming(true)}>
              {t("revoke")}
            </Button>
          ))}
      </div>
      {notice && (
        <p className="text-sm" role="status">
          {notice}
        </p>
      )}
      <Problem>{problem}</Problem>
      {access.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : access.isError ? (
        <Problem>{problemText(access.error)}</Problem>
      ) : (
        <div className="space-y-2 text-sm">
          {access.data.sessions.length === 0 ? (
            <p className="text-muted-foreground">{t("noSessions")}</p>
          ) : (
            <div data-sessions>
              <p className="font-medium">{t.plural("sessions", access.data.sessions.length)}</p>
              <ul className="text-muted-foreground">
                {access.data.sessions.map((s) => (
                  <li key={s.id}>{t("session", { since: when(s.createdAt), seen: when(s.lastSeenAt) })}</li>
                ))}
              </ul>
            </div>
          )}
          {access.data.links.length > 0 && (
            <div data-links>
              <p className="font-medium">{t("links")}</p>
              <ul className="text-muted-foreground">
                {access.data.links.slice(0, 5).map((l) => (
                  <li key={l.id}>
                    {t("link", { when: when(l.createdAt), email: l.sentTo })} ·{" "}
                    {l.usedAt ? t("used") : Date.parse(l.expiresAt) > Date.now() ? t("open", { time: when(l.expiresAt) }) : t("expired")}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** The portal web module: install it in `createWebHost({ modules })` so `portalContract.components.PortalAccess` renders. */
export const portalWeb = mod.define({ components: { PortalAccess } });
export default portalWeb;

// --- the client's portal ---------------------------------------------------------------------

interface PortalEntry {
  id: string;
  source: string;
  title: string;
  body?: string;
  date?: string;
  file?: { name: string; mimeType: string; size: number };
}
interface PortalSectionData {
  key: string;
  label: string;
  items: PortalEntry[];
}
interface PortalFormData {
  id: string;
  source: string;
  title: string;
  description?: string;
  fields: FormField[];
  due?: string;
}
type PortalMe = {
  name: string;
  title: string;
  subject?: string;
  passwordLogin?: boolean;
  logoutPath?: string;
  subjects?: { ref: string; name: string }[];
};
/** `/me` answering that a password login has several subjects and none was picked yet. */
type PortalNeedsSubject = { needsSubject: true; passwordLogin: true; subjects: { ref: string; name: string }[] };
type State =
  | { kind: "loading" }
  | { kind: "expired" }
  | { kind: "signedOut"; loginPath?: string }
  | { kind: "pickSubject"; subjects: { ref: string; name: string }[] }
  | { kind: "error" }
  | { kind: "in"; me: PortalMe; sections: PortalSectionData[]; forms: PortalFormData[] };

/** One form waiting for the client: opens to the fields, checked here as the server will, then sent. */
function PortalFormItem({ form, baseUrl, subject, onSent }: { form: PortalFormData; baseUrl: string; subject?: string; onSent: () => void }) {
  const t = useT(portalStrings);
  const language = useLanguage();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<FormValues>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async () => {
    const { problems } = checkAnswers(form.fields, values);
    setErrors(Object.fromEntries(problems.map((p) => [p.key, t(p.problem === "required" ? "form.missing" : "form.invalid")])));
    if (problems.length) return setProblem(t("form.fix"));
    setBusy(true);
    setProblem(null);
    try {
      const r = await fetch(`${baseUrl}/forms/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source: form.source, id: form.id, answers: values, language, ...(subject ? { subject } : {}) }),
        credentials: "same-origin",
      });
      if (!r.ok) throw new Error(String(r.status));
      onSent();
    } catch {
      setProblem(t("form.error"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="font-medium">{form.title}</span>
        {form.due && <span className="text-sm text-muted-foreground">{t("due", { date: formatDate(form.due, language) })}</span>}
        {!open && (
          <Button size="sm" className="ml-auto" onClick={() => setOpen(true)}>
            {t("fillIn")}
          </Button>
        )}
      </div>
      {form.description && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{form.description}</p>}
      {open && (
        <form
          className="space-y-4"
          aria-label={form.title}
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <FormFields
            fields={form.fields}
            values={values}
            onChange={setValues}
            errors={errors}
            disabled={busy}
            labels={{ required: t("form.required"), signHint: t("form.signHint"), choose: t("form.choose"), yes: t("form.yes"), no: t("form.no") }}
          />
          <Problem>{problem}</Problem>
          <Button type="submit" disabled={busy}>
            {t("send")}
          </Button>
        </form>
      )}
    </li>
  );
}

const sizeText = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} kB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/**
 * The client's portal: signs in with the token after `#` in the link (and
 * drops it from the address bar), then shows what's shared with them. Needs
 * a `LanguageProvider`; nothing from the staff app.
 */
export function PortalApp({ baseUrl }: { baseUrl: string }) {
  const t = useT(portalStrings);
  const language = useLanguage();
  const [state, setState] = useState<State>({ kind: "loading" });
  // Password-mode subject selection (magic-link sessions are bound to one subject server-side).
  const [subject, setSubject] = useState<string | undefined>(undefined);
  const [reload, setReload] = useState(0);
  const [thanks, setThanks] = useState(false);

  useEffect(() => {
    let live = true;
    const json = { "content-type": "application/json" };
    (async () => {
      const token = location.hash.slice(1);
      if (token) {
        // Off the address bar and out of the history before anything else.
        history.replaceState(null, "", location.pathname + location.search);
        const r = await fetch(`${baseUrl}/redeem`, { method: "POST", headers: json, body: JSON.stringify({ token }), credentials: "same-origin" });
        if (!r.ok) {
          // An old link while still signed in: carry on into the portal.
          const still = await fetch(`${baseUrl}/me`, { credentials: "same-origin" });
          if (!still.ok) return live && setState({ kind: r.status === 410 ? "expired" : "error" });
        }
      }
      const subjectQuery = subject ? `&subject=${encodeURIComponent(subject)}` : "";
      const meRes = await fetch(`${baseUrl}/me?language=${language}${subjectQuery}`, { credentials: "same-origin" });
      if (!live) return;
      if (meRes.status === 401) {
        const mode = await fetch(`${baseUrl}/auth-mode`, { credentials: "same-origin" })
          .then((r) => (r.ok ? (r.json() as Promise<{ passwordLogin?: boolean; loginPath?: string }>) : null))
          .catch(() => null);
        return setState({ kind: "signedOut", ...(mode?.passwordLogin && mode.loginPath ? { loginPath: mode.loginPath } : {}) });
      }
      if (!meRes.ok) return setState({ kind: "error" });
      const me = (await meRes.json()) as PortalMe | PortalNeedsSubject;
      // Several password subjects and none picked: show the picker, don't error.
      if ("needsSubject" in me) return setState({ kind: "pickSubject", subjects: me.subjects ?? [] });
      const [items, forms] = await Promise.all([
        fetch(`${baseUrl}/items?language=${language}${subjectQuery}`, { credentials: "same-origin" }),
        fetch(`${baseUrl}/forms?language=${language}${subjectQuery}`, { credentials: "same-origin" }),
      ]);
      if (!live) return;
      if (!items.ok) return setState({ kind: "error" });
      setState({
        kind: "in",
        me,
        sections: ((await items.json()) as { sections: PortalSectionData[] }).sections,
        // A portal without form sources still works.
        forms: forms.ok ? ((await forms.json()) as { forms: PortalFormData[] }).forms : [],
      });
    })().catch(() => live && setState({ kind: "error" }));
    return () => {
      live = false;
    };
  }, [baseUrl, language, reload, subject]);

  const signOut = async () => {
    // A password login lives in the client realm: end that session too,
    // or the next visit silently signs straight back in.
    if (state.kind === "in" && state.me.passwordLogin && state.me.logoutPath) {
      await fetch(state.me.logoutPath, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", credentials: "same-origin" }).catch(
        () => undefined,
      );
    }
    await fetch(`${baseUrl}/logout`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", credentials: "same-origin" }).catch(
      () => undefined,
    );
    const mode = await fetch(`${baseUrl}/auth-mode`, { credentials: "same-origin" })
      .then((r) => (r.ok ? (r.json() as Promise<{ passwordLogin?: boolean; loginPath?: string }>) : null))
      .catch(() => null);
    setState({ kind: "signedOut", ...(mode?.passwordLogin && mode.loginPath ? { loginPath: mode.loginPath } : {}) });
  };

  const message = (title: string, text?: string) => (
    <div className="mx-auto max-w-md space-y-2 p-8 text-center" role="status">
      <p className="text-lg font-medium">{title}</p>
      {text && <p className="text-sm text-muted-foreground">{text}</p>}
    </div>
  );
  if (state.kind === "loading") return message(t("signingIn"));
  if (state.kind === "expired") return message(t("linkExpired"), t("askForLink"));
  if (state.kind === "signedOut")
    return state.loginPath ? (
      <div className="mx-auto max-w-md space-y-3 p-8 text-center" role="status">
        <p className="text-lg font-medium">{t("signedOut")}</p>
        <p>
          <a className="font-medium underline" href={state.loginPath}>
            {t("passwordSignIn")}
          </a>
        </p>
        <p className="text-sm text-muted-foreground">{t("askForLink")}</p>
      </div>
    ) : (
      message(t("signedOut"), t("askForLink"))
    );
  if (state.kind === "error") return message(t("portalError"));
  if (state.kind === "pickSubject")
    return (
      <div className="mx-auto max-w-md space-y-3 p-8 text-center" role="status">
        <p className="text-lg font-medium">{t("pickSubject")}</p>
        <div className="flex flex-wrap justify-center gap-2">
          {state.subjects.map((sub) => (
            <Button key={sub.ref} type="button" onClick={() => setSubject(sub.ref)}>
              {sub.name || sub.ref}
            </Button>
          ))}
        </div>
      </div>
    );

  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <header className="flex flex-wrap items-baseline gap-3">
        <div className="flex-1">
          {state.me.title && <p className="text-sm text-muted-foreground">{state.me.title}</p>}
          <h1 className="text-2xl font-semibold">{t("hello", { name: state.me.name })}</h1>
        </div>
        <Button variant="ghost" onClick={() => void signOut()}>
          {t("signOut")}
        </Button>
      </header>
      {thanks && (
        <Alert variant="success">
          <AlertDescription>{t("thanks")}</AlertDescription>
        </Alert>
      )}
      {state.me.passwordLogin && (state.me.subjects?.length ?? 0) > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("hello", { name: "" })}>
          {state.me.subjects!.map((s) => (
            <Button
              key={s.ref}
              type="button"
              variant={subject === s.ref || (!subject && state.me.subject === s.ref) ? "default" : "secondary"}
              size="sm"
              onClick={() => setSubject(s.ref)}
            >
              {s.name || s.ref}
            </Button>
          ))}
        </div>
      )}
      {state.forms.length > 0 && (
        <section className="space-y-2" aria-label={t("toFill")} data-section="forms">
          <h2 className="text-lg font-semibold">{t("toFill")}</h2>
          <ul className="space-y-3">
            {state.forms.map((form) => (
              <PortalFormItem
                key={`${form.source}:${form.id}`}
                form={form}
                baseUrl={baseUrl}
                subject={state.me.passwordLogin ? (subject ?? state.me.subject) : undefined}
                onSent={() => {
                  setThanks(true);
                  setReload((n) => n + 1);
                }}
              />
            ))}
          </ul>
        </section>
      )}
      {state.sections.length === 0 && state.forms.length === 0 && <p className="text-muted-foreground">{t("nothing")}</p>}
      {state.sections.map((section) => (
        <section key={section.key} className="space-y-2" aria-label={section.label} data-section={section.key}>
          <h2 className="text-lg font-semibold">{section.label}</h2>
          <ul className="divide-y rounded-lg border bg-card">
            {section.items.map((item) => (
              <li key={`${item.source}:${item.id}`} className="space-y-1 p-4 text-sm">
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <span className="font-medium">{item.title}</span>
                  {item.date && <span className="text-muted-foreground">{formatDateTime(item.date, language, zone())}</span>}
                </div>
                {item.body && <p className="whitespace-pre-wrap text-muted-foreground">{item.body}</p>}
                {item.file && (
                  <a
                    className="inline-block font-medium underline"
                    href={`${baseUrl}/file?source=${encodeURIComponent(item.source)}&id=${encodeURIComponent(item.id)}${state.me.passwordLogin ? `&subject=${encodeURIComponent(subject ?? state.me.subject ?? "")}` : ""}`}
                    download={item.file.name}
                  >
                    {t("download")} · {sizeText(item.file.size)}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}
