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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from "@hakeee/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode, type SubmitEvent } from "react";
import { createTelemetryClient, type TelemetryHandle } from "./telemetry.js";
import {
  aiContract,
  BROWSER_SPEECH_MODEL,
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
      <MyAiSettings />
      {manager && <Settings />}
      {manager && <Usage />}
    </main>
  );
}

/** Recent client telemetry spans (own, or all in the org for managers): what remote browsers actually experienced. */
function TelemetryRecent() {
  const t = mod.useT();
  const ai = mod.useModule(aiContract);
  const telemetry = ai.queries.telemetry.useQuery({});
  const spans = telemetry.data?.spans ?? [];
  const summary = (attrs: Record<string, string | number | boolean>) =>
    ["model", "audioSec", "inferMs", "loadMs", "ms", "chars", "error"]
      .filter((k) => k in attrs)
      .map((k) => `${k}=${attrs[k]}`)
      .join(" ");
  return (
    <div className="space-y-1 text-sm">
      <p className="font-medium">{t("my.telemetry.title")}</p>
      {spans.length === 0 ? (
        <p className="text-muted-foreground">{t("my.telemetry.empty")}</p>
      ) : (
        <ul className="space-y-0.5 font-mono text-xs text-muted-foreground">
          {spans.slice(0, 8).map((s) => (
            <li key={s.spanId}>
              {new Date(s.startTimeUnixMs).toLocaleTimeString("en-GB")} · {s.name} ·{" "}
              {s.endTimeUnixMs != null ? `${((s.endTimeUnixMs - s.startTimeUnixMs) / 1000).toFixed(1)}s` : "…"} · {s.status}
              {summary(s.attributes) ? ` · ${summary(s.attributes)}` : ""}
              {s.events.length ? ` · events: ${s.events.map((e) => e.name).join(", ")}` : ""}
            </li>
          ))}
        </ul>
      )}
      <Button type="button" size="sm" variant="ghost" disabled={telemetry.isFetching} onClick={() => void telemetry.refetch()}>
        {t("my.telemetry.refresh")}
      </Button>
    </div>
  );
}

/** This person's settings for this browser: dictation audio source, the cloud opt-out, and the locally cached speech model. */
function MyAiSettings() {
  const t = mod.useT();
  const ai = mod.useModule(aiContract);
  const status = ai.queries.status.useQuery({});
  const [settings, setSettings] = useState<UserAiSettings>(loadUserAiSettings);
  const host = useWebHost();
  const telemetry = useMemo(() => createTelemetryClient({ endpoint: new URL(host.url("/ai/telemetry"), location.href).href }), [host]);
  const [cacheInfo, setCacheInfo] = useState<{ cached: boolean; bytes: number | null } | null>(null);
  const [downloading, setDownloading] = useState<number | null>(null);
  const [speedTest, setSpeedTest] = useState<string | null>(null);
  const [storageEst, setStorageEst] = useState<{ usage: number; quota: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [runs, setRuns] = useState<LocalDictateRun[]>(loadDictateRuns);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    void browserModelCacheInfo(settings.browserModel).then((info) => {
      if (alive) setCacheInfo(info);
    });
    void navigator.storage
      ?.estimate()
      .then((est) => {
        if (alive && est.usage != null && est.quota != null) setStorageEst({ usage: est.usage, quota: est.quota });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [settings.browserModel]);

  const runSpeedTest = async () => {
    setProblem(null);
    setSpeedTest(null);
    const span = telemetry.span("dictate.speedtest", { model: settings.browserModel, devicePref: settings.browserDevice });
    try {
      const loadStart = performance.now();
      const loaded = await loadLocalPipe(settings.browserModel, settings.browserDevice, (pct) => setDownloading(pct));
      const loadMs = Math.round(performance.now() - loadStart);
      span.event("model.loaded", { loadMs, device: loaded.device, threads: loaded.threads });
      const sr = 16000;
      const offline = new OfflineAudioContext(1, sr * 3, sr);
      const osc = offline.createOscillator();
      osc.frequency.value = 440;
      const gain = offline.createGain();
      gain.gain.value = 0.2;
      osc.connect(gain).connect(offline.destination);
      osc.start();
      osc.stop(3);
      const buf = await offline.startRendering();
      const inferStart = performance.now();
      const out = await loaded.pipe(buf.getChannelData(0), { chunk_length_s: 30, stride_length_s: 5 });
      const inferMs = Math.round(performance.now() - inferStart);
      const text = out.text.trim();
      recordDictateRun({
        at: new Date().toISOString(),
        model: settings.browserModel,
        audioSec: 3,
        decodeMs: 0,
        inferMs,
        chars: text.length,
        device: loaded.device,
        threads: loaded.threads,
      });
      setRuns(loadDictateRuns());
      span.end("ok", { loadMs, inferMs, device: loaded.device, threads: loaded.threads });
      setSpeedTest(
        t("my.speedtest.done", {
          load: (loadMs / 1000).toFixed(1),
          infer: (inferMs / 1000).toFixed(1),
          device: loaded.device,
          threads: loaded.threads,
        }),
      );
      await refreshCache();
    } catch (error) {
      span.end("error", { error: error instanceof Error ? error.message : String(error) });
      setProblem(`${t("dictate.failed")} (${error instanceof Error ? `${error.name}: ${error.message}` : String(error)})`);
    }
  };
  const save = (patch: Partial<UserAiSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveUserAiSettings(next);
  };
  const refreshCache = async () => setCacheInfo(await browserModelCacheInfo(settings.browserModel));
  const fmtSize = (n: number) => (n >= 1048576 ? `${Math.round(n / 1048576)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  if (!status.data) return null;
  return (
    <section className="space-y-3" aria-label={t("my.title")}>
      <h2 className="text-lg font-semibold">{t("my.title")}</h2>
      {status.data.speech && (
        <>
          <label className="block space-y-1 text-sm">
            <span>{t("my.audio")}</span>
            <Select value={settings.audioMode} onValueChange={(v) => save({ audioMode: v as UserAiSettings["audioMode"] })}>
              <SelectTrigger aria-label={t("my.audio")} className="w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">{t("my.audio.auto")}</SelectItem>
                <SelectItem value="browser">{t("models.browser")}</SelectItem>
                <SelectItem value="server">{t("my.audio.server")}</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <label className="block space-y-1 text-sm">
            <span>{t("my.model")}</span>
            <Select value={settings.browserModel} onValueChange={(v) => save({ browserModel: v })}>
              <SelectTrigger aria-label={t("my.model")} className="w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Xenova/whisper-tiny">{t("my.model.tiny")}</SelectItem>
                <SelectItem value="Xenova/whisper-base">{t("my.model.base")}</SelectItem>
                <SelectItem value="Xenova/whisper-small">{t("my.model.small")}</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <label className="block space-y-1 text-sm">
            <span>{t("my.device")}</span>
            <Select value={settings.browserDevice} onValueChange={(v) => save({ browserDevice: v })}>
              <SelectTrigger aria-label={t("my.device")} className="w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="wasm">{t("my.device.wasm")}</SelectItem>
                <SelectItem value="webgpu">{t("my.device.webgpu")}</SelectItem>
                <SelectItem value="auto">{t("my.device.auto")}</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <div className="space-y-1 text-sm">
            <p role="status" className="text-muted-foreground">
              {cacheInfo === null
                ? "…"
                : cacheInfo.cached
                  ? t("my.cache.cached", { size: cacheInfo.bytes != null ? fmtSize(cacheInfo.bytes) : "?" })
                  : t("my.cache.missing")}
              {downloading !== null ? ` · ${t("dictate.localDownloading", { pct: downloading })}` : ""}
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={downloading !== null || cacheInfo?.cached}
                onClick={async () => {
                  setProblem(null);
                  setDownloading(0);
                  try {
                    await loadLocalPipe(settings.browserModel, settings.browserDevice, (pct) => setDownloading(pct));
                    await refreshCache();
                  } catch (error) {
                    setProblem(`${t("dictate.failed")} (${error instanceof Error ? `${error.name}: ${error.message}` : String(error)})`);
                  } finally {
                    setDownloading(null);
                  }
                }}
              >
                {t("my.cache.download")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={downloading !== null || !cacheInfo?.cached}
                onClick={async () => {
                  await clearBrowserModelCache();
                  await refreshCache();
                }}
              >
                {t("my.cache.clear")}
              </Button>
            </div>
          </div>
          <div className="space-y-1 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="secondary" disabled={downloading !== null} onClick={() => void runSpeedTest()}>
                {t("my.speedtest")}
              </Button>
              {speedTest && (
                <span role="status" className="text-muted-foreground">
                  {speedTest}
                </span>
              )}
              {storageEst && (
                <span className="text-muted-foreground">{t("my.storage", { usage: fmtSize(storageEst.usage), quota: fmtSize(storageEst.quota) })}</span>
              )}
            </div>
            <p className="text-muted-foreground">
              {(() => {
                const envInfo = localExecutionEnv();
                return `${envInfo.hardwareConcurrency ?? "?"} cores · ${
                  envInfo.crossOriginIsolated ? t("my.deviceThreads") : t("my.deviceSingleThread")
                }${envInfo.deviceMemoryGb != null ? ` · ~${envInfo.deviceMemoryGb} GB` : ""}`;
              })()}
            </p>
            <p className="font-medium">{t("my.runs")}</p>
            {runs.length === 0 ? (
              <p className="text-muted-foreground">{t("my.runs.empty")}</p>
            ) : (
              <ul className="space-y-0.5 font-mono text-xs text-muted-foreground">
                {runs.slice(0, 5).map((r, i) => (
                  <li key={`${r.at}-${i}`}>
                    {new Date(r.at).toLocaleTimeString("en-GB")} · {r.audioSec}s audio · inference {(r.inferMs / 1000).toFixed(1)}s · decode {r.decodeMs}ms ·{" "}
                    {r.chars} chars · {r.model.split("/").pop()}
                    {r.device ? ` · ${r.device}` : ""}
                    {r.threads ? ` · ${r.threads}t` : ""}
                  </li>
                ))}
              </ul>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={async () => {
                try {
                  const payload = {
                    settings,
                    cache: cacheInfo,
                    runs: loadDictateRuns(),
                    env: { ...localExecutionEnv(), webgpu: await probeWebGpuAdapter() },
                  };
                  await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                } catch (error) {
                  setProblem(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
                }
              }}
            >
              {copied ? t("my.debugCopied") : t("my.debug")}
            </Button>
          </div>
        </>
      )}
      <TelemetryRecent />
      <div className="space-y-1">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox aria-label={t("my.remote")} checked={settings.allowRemote} onCheckedChange={(v) => save({ allowRemote: v === true })} />
          {t("my.remote")}
        </label>
        <p className="pl-6 text-xs text-muted-foreground">{t("my.remote.hint")}</p>
      </div>
      <Problem>{problem}</Problem>
    </section>
  );
}

function Settings() {
  const t = mod.useT();
  const language = useLanguage();
  const ai = mod.useModule(aiContract);
  const settings = ai.queries.settings.useQuery({});
  const status = ai.queries.status.useQuery({});
  const models = ai.queries.models.useQuery({});
  const [draft, setDraft] = useState<{
    enabled: boolean;
    allowCloud: boolean;
    textModel: string | null;
    speechModel: string | null;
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
    textModel: settings.data.textModel,
    speechModel: settings.data.speechModel,
    disabledTasks: settings.data.disabledTasks,
    disabledSources: settings.data.disabledSources,
    subjects: settings.data.subjects,
  };
  const available = models.data?.available ?? [];
  const modelOptions = (modality: string, choice: string | null) => {
    const fitting = available.filter((m) => m.modalities.includes(modality));
    const withChoice =
      choice && !fitting.some((m) => m.id === choice)
        ? [...fitting, { id: choice, provider: "", model: choice, modalities: [modality], started: null }]
        : fitting;
    return withChoice;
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
      {(modelOptions("chat", current.textModel).length > 0 ||
        current.textModel ||
        (status.data?.speech && (modelOptions("audio", current.speechModel).length > 0 || current.speechModel))) && (
        <fieldset className="space-y-2" disabled={!current.enabled}>
          <legend className="text-sm font-medium">{t("models.title")}</legend>
          <p className="text-xs text-muted-foreground">{t("models.hint")}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span>{t("models.text")}</span>
              <Select value={current.textModel ?? "auto"} onValueChange={(v) => setDraft({ ...current, textModel: v === "auto" ? null : v })}>
                <SelectTrigger aria-label={t("models.text")} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">{t("models.auto")}</SelectItem>
                  {modelOptions("chat", current.textModel).map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.id}
                      {m.started === false ? " · " + t("models.loadable") : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            {status.data?.speech && (
              <label className="space-y-1 text-sm">
                <span>{t("models.speech")}</span>
                <Select value={current.speechModel ?? "auto"} onValueChange={(v) => setDraft({ ...current, speechModel: v === "auto" ? null : v })}>
                  <SelectTrigger aria-label={t("models.speech")} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{t("models.auto")}</SelectItem>
                    <SelectItem value={BROWSER_SPEECH_MODEL}>{t("models.browser")}</SelectItem>
                    {modelOptions("audio", current.speechModel).map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.id}
                        {m.started === false ? " · " + t("models.loadable") : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {current.speechModel === BROWSER_SPEECH_MODEL && <span className="block text-xs text-muted-foreground">{t("models.browserHint")}</span>}
              </label>
            )}
          </div>
        </fieldset>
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
  const [userSettings] = useState(loadUserAiSettings);
  const telemetry = useMemo(() => createTelemetryClient({ endpoint: new URL(host.url("/ai/telemetry"), location.href).href }), [host]);
  if (!status.data?.enabled || !status.data.provider || !status.data.tasks.some((x) => x.key === task && x.enabled)) return null;
  // This browser opted out of cloud AI: a cloud-backed draft button stays hidden here.
  if (!userSettings.allowRemote && status.data.provider.kind === "cloud") return null;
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
    const span = telemetry.span("ai.draft", { task, language });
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
      span.end("ok", { model: result.model, chars: result.text.length, viaStream: live !== null });
    } catch (error) {
      span.end("error", { error: error instanceof Error ? error.message : String(error) });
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

/**
 * One mic start at a time, process-wide: two starts racing (a remount's auto-start meeting the first
 * one's still-loading audio code) made the second fail and its error path stop the first — speaking
 * then wrote nothing, with only a small error line to show for it.
 */
let micStartInFlight: Promise<void> | null = null;

type LocalPipe = (audio: Float32Array, options: { language?: string; chunk_length_s: number; stride_length_s: number }) => Promise<{ text: string }>;

const localPipePromises = new Map<string, Promise<LoadedLocalPipe>>();

/** Browser Whisper models offered in settings, smallest/fastest first. */
export const BROWSER_WHISPER_MODELS = ["Xenova/whisper-tiny", "Xenova/whisper-base", "Xenova/whisper-small"] as const;
export const DEFAULT_BROWSER_WHISPER_MODEL: (typeof BROWSER_WHISPER_MODELS)[number] = "Xenova/whisper-base";

export interface LoadedLocalPipe {
  pipe: LocalPipe;
  device: string;
  threads: number;
}

/**
 * The browser-local Whisper pipeline (transformers.js): downloaded once, then cached by the
 * browser. The WASM binaries come from the CDN at the bundled version so apps don't bundle them.
 * Backend order follows the user's device preference; "auto" tries WebGPU first (30 s budget)
 * then WASM. WASM thread count is set explicitly (multi-threaded only under cross-origin isolation).
 */
function loadLocalPipe(model: string, devicePref: string, onProgress: (pct: number | null) => void): Promise<LoadedLocalPipe> {
  const key = `${devicePref}|${model}`;
  let promise = localPipePromises.get(key);
  if (!promise) {
    promise = (async () => {
      const { pipeline, env } = await import("@huggingface/transformers");
      env.allowLocalModels = false;
      const threads = self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 1) : 1;
      // The wasm glue must come from onnxruntime-web's own dist (exact version transformers depends on):
      // the transformers dist only carries the .jsep variant, and the loader asks for ort-wasm-simd-threaded.mjs.
      if (env.backends.onnx.wasm) {
        env.backends.onnx.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0-dev.20250409-89f8206ba4/dist/";
        env.backends.onnx.wasm.numThreads = threads;
      }
      const progress = (p: { status?: string; progress?: number }) => {
        if (p.status === "progress") onProgress(typeof p.progress === "number" ? Math.round(p.progress) : null);
      };
      // WASM gets a second chance single-threaded: threaded workers are the fragile part on some browsers.
      const attempts: { device: string; threads: number }[] =
        devicePref === "wasm"
          ? [
              { device: "wasm", threads },
              { device: "wasm", threads: 1 },
            ]
          : devicePref === "webgpu"
            ? [
                { device: "webgpu", threads: 1 },
                { device: "wasm", threads },
                { device: "wasm", threads: 1 },
              ]
            : [
                { device: "webgpu", threads: 1 },
                { device: "wasm", threads },
                { device: "wasm", threads: 1 },
              ];
      const failures: string[] = [];
      for (const { device, threads: attemptThreads } of attempts) {
        try {
          if (env.backends.onnx.wasm) env.backends.onnx.wasm.numThreads = attemptThreads;
          const attempt = pipeline("automatic-speech-recognition", model, {
            dtype: "q8",
            device,
            progress_callback: progress,
          } as Parameters<typeof pipeline>[2]);
          const pipe =
            device === "webgpu"
              ? await Promise.race([attempt, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("webgpu load timed out")), 30000))])
              : await attempt;
          onProgress(null);
          return { pipe: pipe as unknown as LocalPipe, device, threads: attemptThreads };
        } catch (error) {
          failures.push(`${device}${device === "wasm" ? `/${attemptThreads}t` : ""}: ${error instanceof Error ? error.message : String(error)}`);
          onProgress(null);
        }
      }
      throw new Error(`no backend could load the speech model (${failures.join(" | ")})`);
    })().catch((error) => {
      localPipePromises.delete(key);
      throw error;
    });
    localPipePromises.set(key, promise);
  }
  return promise;
}

/** Per-browser AI preferences (not synced anywhere): audio source, the cloud opt-out, and first-dictate offer state. */
export interface UserAiSettings {
  audioMode: "auto" | "browser" | "server";
  allowRemote: boolean;
  /** Browser-local Whisper model id (see BROWSER_WHISPER_MODELS). */
  browserModel: string;
  /** Local inference backend: "wasm" (CPU, predictable) by default; "webgpu" tries the GPU first, "auto" = webgpu → wasm. */
  browserDevice: string;
}

const USER_SETTINGS_KEY = "ai:user-settings:v1";
const DICTATE_OFFER_KEY = "ai:dictate-offer-seen:v1";
const BROWSER_MODEL_CACHE = "transformers-cache";

export function loadUserAiSettings(): UserAiSettings {
  const fallback: UserAiSettings = { audioMode: "auto", allowRemote: true, browserModel: DEFAULT_BROWSER_WHISPER_MODEL, browserDevice: "wasm" };
  try {
    const raw = localStorage.getItem(USER_SETTINGS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<UserAiSettings>;
    return {
      audioMode: parsed.audioMode === "browser" || parsed.audioMode === "server" ? parsed.audioMode : "auto",
      allowRemote: parsed.allowRemote !== false,
      browserModel:
        typeof parsed.browserModel === "string" && (BROWSER_WHISPER_MODELS as readonly string[]).includes(parsed.browserModel)
          ? parsed.browserModel
          : DEFAULT_BROWSER_WHISPER_MODEL,
      browserDevice: parsed.browserDevice === "webgpu" || parsed.browserDevice === "auto" ? parsed.browserDevice : "wasm",
    };
  } catch {
    return fallback;
  }
}

/** Recent local-transcription timings (this browser only), newest first. */
export interface LocalDictateRun {
  at: string;
  model: string;
  audioSec: number;
  decodeMs: number;
  inferMs: number;
  chars: number;
  device?: string;
  threads?: number;
}

const RUNS_KEY = "ai:dictate-runs:v1";

export function loadDictateRuns(): LocalDictateRun[] {
  try {
    const raw = localStorage.getItem(RUNS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is LocalDictateRun =>
        !!r && typeof r === "object" && typeof (r as LocalDictateRun).at === "string" && typeof (r as LocalDictateRun).inferMs === "number",
    );
  } catch {
    return [];
  }
}

function recordDictateRun(run: LocalDictateRun) {
  try {
    localStorage.setItem(RUNS_KEY, JSON.stringify([run, ...loadDictateRuns()].slice(0, 10)));
  } catch {
    /* private mode: timings just aren't kept */
  }
}

/** Is a WebGPU adapter actually obtainable here (navigator.gpu existing is not enough on Linux Chrome)? */
export async function probeWebGpuAdapter(): Promise<string> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    if (!gpu) return "unsupported (no navigator.gpu)";
    const adapter = await gpu.requestAdapter();
    return adapter ? "available" : "null adapter";
  } catch (error) {
    return `error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * Whether on-device Whisper is worth running here: multi-threaded WASM (cross-origin isolated, 4+ cores)
 * or a working WebGPU adapter. Single-threaded WASM on a phone took ~115 s for 5 s of audio, so
 * without one of these the server path is used instead of silently crawling.
 */
export async function localSpeechViable(): Promise<boolean> {
  if (typeof self !== "undefined" && self.crossOriginIsolated && (navigator.hardwareConcurrency ?? 1) >= 4) return true;
  return (await probeWebGpuAdapter()) === "available";
}

/** What this browser/device offers the local pipeline (diagnostics for slow dictation). */
export function localExecutionEnv() {
  return {
    crossOriginIsolated: typeof self !== "undefined" ? self.crossOriginIsolated : false,
    hardwareConcurrency: typeof navigator !== "undefined" ? navigator.hardwareConcurrency : null,
    deviceMemoryGb: typeof navigator !== "undefined" ? ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null) : null,
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
    // Why isolation may be off even when the server sends COOP/COEP: insecure origin (plain-http LAN
    // address), the page framed by another page, or an old page/service worker served from cache.
    origin: typeof location !== "undefined" ? location.origin : "",
    secureContext: typeof self !== "undefined" ? self.isSecureContext : false,
    framed: typeof window !== "undefined" ? window.top !== window : false,
    serviceWorker: typeof navigator !== "undefined" && "serviceWorker" in navigator ? Boolean(navigator.serviceWorker.controller) : false,
  };
}

function saveUserAiSettings(settings: UserAiSettings) {
  try {
    localStorage.setItem(USER_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode: settings last this page load only */
  }
}

function dictateOfferSeen(): boolean {
  try {
    return localStorage.getItem(DICTATE_OFFER_KEY) !== null;
  } catch {
    return true;
  }
}

function markDictateOfferSeen() {
  try {
    localStorage.setItem(DICTATE_OFFER_KEY, "1");
  } catch {
    /* private mode */
  }
}

/** Is this browser Whisper model downloaded, and how much storage does the cache take in this browser? */
export async function browserModelCacheInfo(model: string = DEFAULT_BROWSER_WHISPER_MODEL): Promise<{ cached: boolean; bytes: number | null }> {
  try {
    if (typeof caches === "undefined") return { cached: false, bytes: null };
    const cache = await caches.open(BROWSER_MODEL_CACHE);
    const keys = await cache.keys();
    if (!keys.length) return { cached: false, bytes: 0 };
    // Ready means this model's weights are actually there — a partial/interrupted
    // download leaves other files behind and must not count as cached.
    const slug = model.split("/").pop() ?? model;
    const ready = keys.some((k) => k.url.includes(slug) && k.url.endsWith(".onnx"));
    if (!ready) return { cached: false, bytes: null };
    let bytes = 0;
    let sized = true;
    for (const req of keys) {
      const res = await cache.match(req);
      const len = res?.headers.get("content-length");
      if (len && Number.isFinite(Number(len))) bytes += Number(len);
      else if (res) bytes += (await res.clone().blob()).size;
      else sized = false;
    }
    return { cached: true, bytes: sized ? bytes : null };
  } catch {
    return { cached: false, bytes: null };
  }
}

async function clearBrowserModelCache() {
  localPipePromises.clear();
  try {
    await caches.delete(BROWSER_MODEL_CACHE);
  } catch {
    /* nothing to clear */
  }
}

const LOCAL_LANG_NAMES: Record<string, string> = {
  en: "english",
  cs: "czech",
  sk: "slovak",
  sv: "swedish",
  de: "german",
  fr: "french",
  pl: "polish",
  uk: "ukrainian",
};

/** The dictation socket's address: the module's route on the page's host, ws:// or wss://. */
const socketUrl = (host: WebHost, path: string) => new URL(host.url(path), location.href).href.replace(/^http/, "ws");

/**
 * Speak instead of typing: a press opens the mic and the module's dictation socket; each sentence, once it's
 * recognised, goes to `onText`; a second press stops. Nothing while AI is off, dictation is switched off or the
 * app has no speech model. The browser asks for the mic the first time.
 */
export function DictateButton({ onText, language: spoken, label, autoStart = false }: DictateButtonProps) {
  const t = mod.useT();
  const pageLanguage = useLanguage();
  const language = spoken ?? pageLanguage;
  const ai = mod.useModule(aiContract);
  const host = useWebHost();
  const telemetry = useMemo(() => createTelemetryClient({ endpoint: new URL(host.url("/ai/telemetry"), location.href).href }), [host]);
  const dictateSpan = useRef<TelemetryHandle | null>(null);
  const status = ai.queries.status.useQuery({});
  const settings = ai.queries.settings.useQuery({});
  const [userSettings, setUserSettingsState] = useState<UserAiSettings>(loadUserAiSettings);
  const [showOffer, setShowOffer] = useState(false);
  const serverOverride = useRef(false);
  const [forcedServer, setForcedServer] = useState(false);
  // This browser's choice wins; "auto" follows the organization's speech model choice.
  const effectiveLocal = userSettings.audioMode === "browser" || (userSettings.audioMode === "auto" && settings.data?.speechModel === BROWSER_SPEECH_MODEL);
  const [dlProgress, setDlProgress] = useState<number | null>(null);
  const [state, setState] = useState<"idle" | "starting" | "listening" | "hearing" | "writing">("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const deliver = useRef(onText);
  deliver.current = onText;
  const started = useRef(false);
  // Leaving the page stops the mic (and lets a remount auto-start again).
  useEffect(
    () => () => {
      started.current = false;
      stop.current?.();
    },
    [],
  );

  const begin = async (forceLocal: boolean): Promise<void> => {
    if (micStartInFlight) return micStartInFlight;
    micStartInFlight = startOnce(forceLocal);
    try {
      await micStartInFlight;
    } finally {
      micStartInFlight = null;
    }
  };

  const start = async (): Promise<void> => {
    if (micStartInFlight || showOffer) return;
    // A device that can't run Whisper at a usable speed never gets the download offer, and an
    // earlier "use this device" choice is overridden: the server transcribes (with a visible note).
    const viable = await localSpeechViable();
    serverOverride.current = !viable && effectiveLocal;
    setForcedServer(serverOverride.current);
    if (!viable) return begin(false);
    // No usable cached model: offer the download before anything records or
    // downloads. A local choice is re-offered every time until the model is
    // ready; a server choice is only ever suggested once per browser.
    if (userSettings.audioMode !== "server" && typeof caches !== "undefined") {
      const info = await browserModelCacheInfo(userSettings.browserModel).catch(() => ({ cached: false, bytes: null }));
      if (!info.cached && (effectiveLocal || !dictateOfferSeen())) {
        setShowOffer(true);
        return;
      }
    }
    return begin(effectiveLocal);
  };

  const offerUseDevice = () => {
    setShowOffer(false);
    markDictateOfferSeen();
    const next: UserAiSettings = { ...userSettings, audioMode: "browser" };
    setUserSettingsState(next);
    saveUserAiSettings(next);
    void begin(true);
  };
  const offerKeepServer = () => {
    setShowOffer(false);
    markDictateOfferSeen();
    void begin(false);
  };

  /** Browser-local dictation: mic + volume VAD here, Whisper in the page; nothing leaves the device. */
  const startLocal = async (): Promise<void> => {
    const span = telemetry.span("dictate.local", {
      model: userSettings.browserModel,
      language,
      isolated: self.crossOriginIsolated,
      devicePref: userSettings.browserDevice,
    });
    dictateSpan.current = span;
    // Download/load first (progress shown): starting the mic before the model
    // is ready loses the first utterance and fails mid-sentence.
    const loadStart = performance.now();
    const loaded = await loadLocalPipe(userSettings.browserModel, userSettings.browserDevice, (pct) => setDlProgress(pct));
    const pipe = loaded.pipe;
    span.event("model.loaded", { loadMs: Math.round(performance.now() - loadStart), device: loaded.device, threads: loaded.threads });
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx({ sampleRate: 16000 });
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    let stopped = false;
    let heard = false;
    let silenceMs = 0;
    let transcribing = false;
    let utterances = 0;
    let totalChars = 0;
    let recorder: MediaRecorder;
    let chunks: Blob[] = [];
    const begin = () => {
      chunks = [];
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      recorder.start(250);
    };
    const commit = async () => {
      if (transcribing || !chunks.length) return;
      transcribing = true;
      const wasHeard = heard;
      heard = false;
      silenceMs = 0;
      if (!stopped) setState("writing");
      const blob = new Blob(chunks, { type: recorder.mimeType });
      await new Promise<void>((resolveStop) => {
        recorder.onstop = () => resolveStop();
        recorder.stop();
      });
      try {
        if (wasHeard && blob.size) {
          const decodeStart = performance.now();
          const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
          const decodeMs = Math.round(performance.now() - decodeStart);
          const langName = LOCAL_LANG_NAMES[language];
          const inferStart = performance.now();
          const out = await pipe(decoded.getChannelData(0), {
            ...(langName ? { language: langName } : {}),
            chunk_length_s: 30,
            stride_length_s: 5,
          });
          const inferMs = Math.round(performance.now() - inferStart);
          const text = out.text.trim();
          recordDictateRun({
            at: new Date().toISOString(),
            model: userSettings.browserModel,
            audioSec: Math.round(decoded.duration * 10) / 10,
            decodeMs,
            inferMs,
            chars: text.length,
            device: loaded.device,
            threads: loaded.threads,
          });
          utterances++;
          totalChars += text.length;
          span.event("utterance", { audioSec: Math.round(decoded.duration * 10) / 10, decodeMs, inferMs, chars: text.length });
          if (text) deliver.current(text);
        }
      } catch {
        if (!stopped) setProblem(t("dictate.failed"));
      }
      transcribing = false;
      if (!stopped) {
        setState("listening");
        begin();
      }
    };
    begin();
    setState("listening");
    const buf = new Float32Array(analyser.fftSize);
    const timer = setInterval(() => {
      if (stopped || transcribing) return;
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      if (rms > 0.03) {
        heard = true;
        silenceMs = 0;
        setState("hearing");
      } else if (heard) {
        silenceMs += 100;
        setState("listening");
        if (silenceMs >= 900) void commit();
      }
    }, 100);
    stop.current = () => {
      stopped = true;
      clearInterval(timer);
      setState("idle");
      void (async () => {
        await commit();
        span.end("ok", { utterances, chars: totalChars });
        if (dictateSpan.current === span) dictateSpan.current = null;
        stream.getTracks().forEach((tr) => tr.stop());
        await ctx.close().catch(() => undefined);
      })();
    };
  };

  const startOnce = async (forceLocal: boolean) => {
    setProblem(null);
    setState("starting");
    try {
      if ((forceLocal || effectiveLocal) && !serverOverride.current) {
        await startLocal();
        return;
      }
      // Loaded on the first press: the audio code stays out of pages nobody dictates on.
      const span = telemetry.span("dictate.server", { language });
      dictateSpan.current = span;
      const dictationStartedAt = performance.now();
      let firstText = true;
      const { Micdrop } = await import("@micdrop/web");
      const onMessage = (item: { role?: string; content?: unknown }) => {
        if (item.role === "user" && typeof item.content === "string" && item.content.trim()) {
          if (firstText) {
            firstText = false;
            span.event("firstText", { ms: Math.round(performance.now() - dictationStartedAt) });
          }
          deliver.current(item.content.trim());
        }
      };
      const onState = (s: { activity: string }) =>
        setState(s.activity === "userSpeaking" ? "hearing" : s.activity === "processing" ? "writing" : s.activity === "listening" ? "listening" : "starting");
      const onError = () => {
        span.end("error", { error: "micdrop error" });
        if (dictateSpan.current === span) dictateSpan.current = null;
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
        span.end("ok");
        if (dictateSpan.current === span) dictateSpan.current = null;
        void Micdrop.stop();
        setState("idle");
      };
      await Micdrop.start({ url: socketUrl(host, `/ai/dictate?language=${encodeURIComponent(language)}`), vad: "volume" });
    } catch (error) {
      dictateSpan.current?.end("error", { error: error instanceof Error ? error.message : String(error) });
      dictateSpan.current = null;
      stop.current?.();
      setState("idle");
      setProblem(
        error instanceof Error && /permission|denied|notallowed/i.test(`${error.name} ${error.message}`)
          ? t("dictate.noMic")
          : error instanceof Error
            ? `${t("dictate.failed")} (${error.name}: ${error.message})`
            : t("dictate.failed"),
      );
    }
  };

  // Auto-start once speech is available (the press that opened this sheet was the gesture). The short
  // delay lets a remount (StrictMode's double effect in dev) settle first, so exactly one start runs.
  useEffect(() => {
    if (!autoStart || !status.data?.enabled || !status.data.speech?.enabled || settings.isPending) return;
    const timer = setTimeout(() => {
      if (started.current) return;
      started.current = true;
      void start();
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, status.data?.enabled, status.data?.speech?.enabled, settings.data?.speechModel]);

  if (!status.data?.enabled || !status.data.speech?.enabled) return null;
  // This browser opted out of cloud AI: cloud dictation stays hidden here (local dictation is unaffected).
  if (!effectiveLocal && !userSettings.allowRemote && status.data.speech.kind === "cloud") return null;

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
      {showOffer && (
        <span role="group" aria-label={t("dictate.offer.use")} className="flex max-w-72 flex-col gap-2 rounded-lg border p-3 text-xs">
          <span>{t("dictate.offer.body")}</span>
          <span className="flex gap-2">
            <Button type="button" size="sm" onClick={offerUseDevice}>
              {t("dictate.offer.use")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={offerKeepServer}>
              {t("dictate.offer.server")}
            </Button>
          </span>
        </span>
      )}
      {forcedServer && <span className="max-w-72 text-xs text-muted-foreground">{t("dictate.localSlow")}</span>}
      {dlProgress !== null && <span className="text-xs text-muted-foreground">{t("dictate.localDownloading", { pct: dlProgress })}</span>}
      {problem && <span className="text-sm font-medium text-destructive">{problem}</span>}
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
  components: { DraftButton, DictateButton, AskKnowledge, Assistant, MyAiSettings },
  nav: [
    { label: (t) => t("ask.nav"), to: aiContract.pages.ask, order: 61 },
    { label: (t) => t("nav"), to: aiContract.pages.settings, order: 85 },
  ],
});
export default aiWeb;
