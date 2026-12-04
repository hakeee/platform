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
 */
import { formatDate, formatNumber } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, useCan, usePersonName, webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Button, Checkbox, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@hakeee/ui";
import { useState, type ReactNode } from "react";
import { aiContract, type DraftButtonProps } from "./contract.js";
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
export function DraftButton({ task, facts, material, instruction, onDraft, label }: DraftButtonProps) {
  const t = mod.useT();
  const language = useLanguage();
  const ai = mod.useModule(aiContract);
  const status = ai.queries.status.useQuery({});
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!status.data?.enabled || !status.data.provider || !status.data.tasks.some((x) => x.key === task)) return null;

  const draft = async () => {
    setBusy(true);
    setProblem(null);
    setModel(null);
    try {
      const result = await ai.commands.draft.call({
        task,
        language,
        ...(facts ? { facts: { ...facts } } : {}),
        ...(material ? { material: [...material] } : {}),
        ...(instruction ? { instruction } : {}),
      });
      onDraft(result.text);
      setModel(result.model);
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
      {problem && <p className="text-xs text-destructive">{problem}</p>}
    </div>
  );
}

/** The AI web module: the settings page, a nav entry and `DraftButton`. */
export const aiWeb = mod.define({
  pages: { settings: SettingsPage },
  components: { DraftButton },
  nav: [{ label: (t) => t("nav"), to: aiContract.pages.settings, order: 85 }],
});
export default aiWeb;
