import { useMemo, useState } from "react";
import { createSpeechClient } from "@hakeee/ai-kit/speech";
import { LLAMA_BASE, MODELS } from "./llama";
import { field, LevelMeter } from "./ui";
import { useMicTranscription, type Mode } from "./useMicTranscription";

const LANGUAGES = [
  { code: "", label: "Auto-detect" },
  { code: "sv", label: "Swedish" },
  { code: "en", label: "English" },
  { code: "da", label: "Danish" },
  { code: "fi", label: "Finnish" },
  { code: "de", label: "German" },
  { code: "fr", label: "French" },
  { code: "es", label: "Spanish" },
];

export function SpeechTab({ router }: { router: boolean }) {
  const [model, setModel] = useState<string>(MODELS.omni);
  const speech = useMemo(() => createSpeechClient({ baseUrl: LLAMA_BASE, model: router ? model : undefined }), [router, model]);
  const mic = useMicTranscription(speech);

  const [mode, setMode] = useState<Mode>("utterance");
  const [language, setLanguage] = useState("sv");
  const [silenceMs, setSilenceMs] = useState(700);
  const [threshold, setThreshold] = useState(0.01);
  const busy = mic.state !== "idle";

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-4 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700">
        <h2 className="font-medium">Microphone</h2>
        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
          <label className="flex flex-col gap-1">
            Model
            <select className={field} value={model} disabled={busy || !router} onChange={(e) => setModel(e.target.value)}>
              <option value={MODELS.omni}>LFM3-Omni-2B</option>
              <option value={MODELS.audio}>LFM3-Audio-2B</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Mode
            <select className={field} value={mode} disabled={busy} onChange={(e) => setMode(e.target.value as Mode)}>
              <option value="utterance">Utterance (per pause)</option>
              <option value="live">Live (word by word)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Language
            <select className={field} value={mode === "live" ? "" : language} disabled={busy || mode === "live"} onChange={(e) => setLanguage(e.target.value)}>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Pause (ms)
            <input
              className={field}
              type="number"
              min={200}
              step={100}
              value={silenceMs}
              disabled={busy}
              onChange={(e) => setSilenceMs(Number(e.target.value))}
            />
          </label>
          <label className="flex flex-col gap-1">
            Silence level
            <input
              className={field}
              type="number"
              min={0.001}
              step={0.005}
              value={threshold}
              disabled={busy}
              onChange={(e) => setThreshold(Number(e.target.value))}
            />
          </label>
        </div>
        {mode === "live" && (
          <p className="text-xs text-neutral-500">Live mode ignores the language and works best in English; other languages may come back translated.</p>
        )}

        <div className="flex items-center gap-3">
          <button
            className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
            disabled={mic.state === "starting" || mic.state === "stopping"}
            onClick={() => (mic.state === "listening" ? void mic.stop() : void mic.start({ mode, language: language || undefined, silenceMs, threshold }))}
          >
            {mic.state === "listening" ? "Stop" : mic.state === "idle" ? "Start listening" : "…"}
          </button>
          <LevelMeter level={mic.level} threshold={threshold} />
          {mic.lastLatencyMs !== null && <span className="text-xs whitespace-nowrap text-neutral-500">last: {mic.lastLatencyMs} ms after pause</span>}
        </div>

        {mic.error && <p className="text-sm text-red-600">{mic.error}</p>}

        {mic.timeline.length > 0 && (
          <details className="text-xs text-neutral-500" open={mic.state === "starting" || mic.utterances.length === 0}>
            <summary className="cursor-pointer">Startup timeline</summary>
            <ol className="mt-1 space-y-0.5 font-mono">
              {mic.timeline.map((entry, i) => (
                <li key={i}>
                  {(entry.ms / 1000).toFixed(2).padStart(6)} s {entry.label}
                </li>
              ))}
            </ol>
          </details>
        )}

        <div className="min-h-32 space-y-2 rounded-md bg-neutral-100 p-3 dark:bg-neutral-900">
          {mic.utterances.length === 0 ? (
            <p className="text-sm text-neutral-500">Transcripts appear here.</p>
          ) : (
            mic.utterances.map((u) => (
              <p key={u.itemId} className={u.done ? "" : "text-neutral-500"}>
                {u.text || "…"}
              </p>
            ))
          )}
        </div>
        {mic.utterances.length > 0 && (
          <div className="flex gap-3 text-sm">
            <button className="underline" onClick={() => void navigator.clipboard.writeText(mic.utterances.map((u) => u.text).join("\n"))}>
              Copy
            </button>
            <button className="underline" onClick={mic.clear}>
              Clear
            </button>
          </div>
        )}
      </section>

      <FileTranscription speech={speech} language={language} />
    </div>
  );
}

function FileTranscription({ speech, language }: { speech: ReturnType<typeof createSpeechClient>; language: string }) {
  const [result, setResult] = useState<{ text: string; ms: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onFile(file: File) {
    setBusy(true);
    setError(null);
    setResult(null);
    const started = performance.now();
    try {
      const text = await speech.transcribe(file, { language: language || undefined, filename: file.name });
      setResult({ text, ms: Math.round(performance.now() - started) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-neutral-300 p-4 dark:border-neutral-700">
      <h2 className="font-medium">Audio file</h2>
      <input
        type="file"
        accept="audio/wav,audio/mpeg,audio/flac,.wav,.mp3,.flac"
        disabled={busy}
        className="text-sm"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void onFile(file);
          e.target.value = "";
        }}
      />
      <p className="text-xs text-neutral-500">WAV, MP3 or FLAC. Uses the language selected above.</p>
      {busy && <p className="text-sm text-neutral-500">Transcribing…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
      {result && (
        <div className="rounded-md bg-neutral-100 p-3 dark:bg-neutral-900">
          <p>{result.text}</p>
          <p className="mt-2 text-xs text-neutral-500">{result.ms} ms</p>
        </div>
      )}
    </section>
  );
}
