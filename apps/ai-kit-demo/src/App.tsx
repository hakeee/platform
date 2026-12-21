import { useState } from "react";
import { AssistantTab } from "./assistant/AssistantTab";
import { CompareTab } from "./CompareTab";
import { DecisionsTab } from "./DecisionsTab";
import { MODEL_INFO, useBrain, useRouterModels, type ModelStatus } from "./llama";
import { SpeechTab } from "./SpeechTab";
import { muted } from "./ui";

const TABS = [
  {
    id: "assistant",
    label: "Assistant",
    blurb: "Voice or text in, tool calls, specialist models, spoken confirmations. Omni listens; a bigger model can do the thinking",
  },
  { id: "speech", label: "Speech to text", blurb: "Live and per-utterance transcription, and file upload" },
  { id: "compare", label: "Compare models", blurb: "The same question to Omni, the specialists and the brain, side by side" },
  { id: "decisions", label: "Decisions", blurb: "d1: probabilities over fixed options" },
] as const;

type TabId = (typeof TABS)[number]["id"];

const STATUS_DOT: Record<ModelStatus, string> = {
  loaded: "bg-green-500",
  loading: "bg-amber-400 animate-pulse",
  downloading: "bg-amber-400 animate-pulse",
  sleeping: "bg-blue-400",
  unloaded: "bg-neutral-400",
  failed: "bg-red-500",
  unknown: "bg-neutral-400",
};

export function App() {
  const [tab, setTab] = useState<TabId>("assistant");
  const { models, server, setLoaded } = useRouterModels();
  const router = server === "router";
  const brain = useBrain();

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-5 p-6">
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h1 className="text-2xl font-semibold">Liquid AI models, locally</h1>
          <span className={`text-sm ${server === "down" ? "text-red-600" : muted}`}>
            {server === "checking"
              ? "checking llama serve…"
              : server === "down"
                ? "llama serve unreachable: run `pnpm --filter @hakeee/ai-kit llama` (nix-shell)"
                : server === "single"
                  ? "single-model server: start the router (`pnpm --filter @hakeee/ai-kit llama`) to use every tab"
                  : "router: models load on first use"}
          </span>
        </div>
        {(models.length > 0 || brain.state === "up") && (
          <div className="flex flex-wrap gap-2">
            {models.map((m) => (
              <button
                key={m.id}
                className="flex items-center gap-2 rounded-full border border-neutral-300 px-3 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                title={`${MODEL_INFO[m.id]?.role ?? m.id}\n${m.status}. Click to ${m.status === "loaded" ? "unload" : "load"}.`}
                onClick={() => void setLoaded(m.id, m.status !== "loaded")}
              >
                <span className={`size-2 rounded-full ${STATUS_DOT[m.status]}`} />
                <span className="font-medium">{MODEL_INFO[m.id]?.label ?? m.id}</span>
                <span className={muted}>{MODEL_INFO[m.id]?.role ?? m.inputs.join(", ")}</span>
              </button>
            ))}
            <span
              className="flex items-center gap-2 rounded-full border border-dashed border-neutral-300 px-3 py-1 text-xs dark:border-neutral-700"
              title="An OpenAI-compatible chat server behind /brain (BRAIN_URL, default http://127.0.0.1:8000). Not managed by the router."
            >
              <span
                className={`size-2 rounded-full ${brain.state === "up" ? "bg-green-500" : brain.state === "down" ? "bg-neutral-400" : "bg-amber-400 animate-pulse"}`}
              />
              <span className="font-medium">{brain.label}</span>
              <span className={muted}>{brain.state === "down" ? "brain: not reachable (BRAIN_URL)" : "Brain: reasoning and tools"}</span>
            </span>
          </div>
        )}
        <nav className="flex flex-wrap gap-1 border-b border-neutral-300 dark:border-neutral-700">
          {TABS.map((t) => (
            <button
              key={t.id}
              title={t.blurb}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t.id ? "border-neutral-900 font-medium dark:border-neutral-100" : `border-transparent ${muted}`}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <p className={`text-sm ${muted}`}>{TABS.find((t) => t.id === tab)?.blurb}</p>
      </header>

      {/* Tabs stay mounted, so a conversation or result survives switching. */}
      <div hidden={tab !== "assistant"}>
        <AssistantTab router={router} brain={brain} />
      </div>
      <div hidden={tab !== "speech"}>
        <SpeechTab router={router} />
      </div>
      <div hidden={tab !== "compare"}>
        <CompareTab router={router} brain={brain} />
      </div>
      <div hidden={tab !== "decisions"}>
        <DecisionsTab router={router} />
      </div>
    </main>
  );
}
