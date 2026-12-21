import { useMemo, useRef, useState } from "react";
import { createChatClient, userMessage } from "@hakeee/ai-kit";
import { BRAIN_BASE, LLAMA_BASE, MODEL_INFO, MODELS, readAsDataUrl, sampleImage, type Brain } from "./llama";
import { field, muted, primaryButton, Rich, secondaryButton, Section, seconds, Toggle } from "./ui";

const CANDIDATES = [MODELS.omni, MODELS.vision, MODELS.thinker, "brain"] as const;
type Candidate = (typeof CANDIDATES)[number];
/** Text-only candidates. */
const TEXT_ONLY: readonly Candidate[] = [MODELS.thinker, "brain"];

const PRESETS: { label: string; prompt: string; image?: string; expect: string }[] = [
  { label: "Receipt total", prompt: "Vad blir totalsumman på kvittot? Vilken vara är dyrast? Svara kort.", image: "receipt.png", expect: "182,83, Kaffe" },
  {
    label: "Count shapes",
    prompt: "How many blue squares and how many green triangles are in the image? Answer briefly.",
    image: "shapes.png",
    expect: "7 blue squares, 3 green triangles",
  },
  { label: "Read a list", prompt: "Vad står på listan? Svara kort.", image: "list.png", expect: "the handwritten-style list" },
  {
    label: "Time arithmetic",
    prompt: "Jag har tre möten på 45 minuter vardera med 10 minuters paus mellan dem. Det första börjar 13:20. När slutar det sista? Svara kort.",
    expect: "15:55",
  },
  { label: '"Halv åtta"', prompt: 'Vad är klockan "halv åtta" på morgonen, skrivet som HH:MM? Svara bara med tiden.', expect: "07:30 (not 08:30)" },
];

interface Run {
  model: Candidate;
  state: "waiting" | "running" | "done" | "error";
  text: string;
  reasoning: string;
  ms?: number;
  tokens?: number;
  error?: string;
}

export function CompareTab({ router, brain }: { router: boolean; brain: Brain }) {
  const [prompt, setPrompt] = useState(PRESETS[0]!.prompt);
  const [image, setImage] = useState<string | undefined>();
  const [expect, setExpect] = useState<string | undefined>();
  const [selected, setSelected] = useState<Record<Candidate, boolean>>({ omni: true, vision: true, thinker: true, brain: true });
  const [brainThinks, setBrainThinks] = useState(true);
  const [runs, setRuns] = useState<Run[]>([]);
  const [running, setRunning] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const clients = useMemo(
    () =>
      Object.fromEntries(
        CANDIDATES.map((m) => [
          m,
          m === "brain"
            ? createChatClient({ baseUrl: BRAIN_BASE, model: brain.model })
            : createChatClient({ baseUrl: LLAMA_BASE, model: router ? m : undefined }),
        ]),
      ) as Record<Candidate, ReturnType<typeof createChatClient>>,
    [router, brain.model],
  );
  const label = (m: Candidate) => (m === "brain" ? brain.label : MODEL_INFO[m]?.label);
  const available = (m: Candidate) => !(image && TEXT_ONLY.includes(m)) && !(m === "brain" && brain.state !== "up");

  const usable = (m: Candidate) => selected[m] && available(m);

  async function run() {
    const models = CANDIDATES.filter(usable);
    setRuns(models.map((model) => ({ model, state: "waiting", text: "", reasoning: "" })));
    setRunning(true);
    abort.current = new AbortController();
    const patch = (model: Candidate, change: Partial<Run>) => setRuns((list) => list.map((r) => (r.model === model ? { ...r, ...change } : r)));
    // One after another: on CPU, running them at once would skew every timing.
    for (const model of models) {
      if (abort.current.signal.aborted) break;
      patch(model, { state: "running" });
      try {
        let text = "";
        let reasoning = "";
        const result = await clients[model].complete({
          messages: [userMessage(prompt, image ? [image] : [])],
          maxTokens: 4096,
          temperature: 0,
          signal: abort.current.signal,
          // The LFM models think by default; this brain only when asked.
          extra: model === "brain" && brainThinks ? { reasoning_effort: "medium" } : undefined,
          onDelta: (delta) => {
            text += delta.text ?? "";
            reasoning += delta.reasoning ?? "";
            patch(model, { text, reasoning });
          },
        });
        patch(model, { state: "done", text: result.text, reasoning: result.reasoning, ms: result.ms, tokens: result.usage.outputTokens });
      } catch (e) {
        patch(model, { state: "error", error: e instanceof Error ? e.message : String(e) });
      }
    }
    setRunning(false);
  }

  return (
    <div className="flex flex-col gap-6">
      <Section title="Same question, different models">
        <p className={`text-sm ${muted}`}>
          Omni answers at once. The small specialists think first: slower, and more often right on numbers, counting and time maths. The brain ({brain.label}, a
          35B mixture-of-experts with 3B active) is the one the assistant uses for reasoning and tools when it is running.
        </p>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              className={secondaryButton}
              disabled={running}
              onClick={async () => {
                setPrompt(preset.prompt);
                setExpect(preset.expect);
                setImage(preset.image ? await sampleImage(preset.image) : undefined);
              }}
            >
              {preset.image && "🖼 "}
              {preset.label}
            </button>
          ))}
        </div>
        <div className="flex gap-3">
          <textarea className={`${field} flex-1 py-2`} rows={3} value={prompt} disabled={running} onChange={(e) => setPrompt(e.target.value)} />
          <div className="flex w-36 flex-col items-center justify-center gap-1 text-xs">
            {image ? (
              <>
                <img src={image} alt="" className="max-h-20 rounded border border-neutral-300 dark:border-neutral-700" />
                <button className="underline" onClick={() => setImage(undefined)}>
                  Remove image
                </button>
              </>
            ) : (
              <label className={`${secondaryButton} cursor-pointer`}>
                Add image
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void readAsDataUrl(file).then(setImage);
                    e.target.value = "";
                  }}
                />
              </label>
            )}
          </div>
        </div>
        {expect && <p className={`text-xs ${muted}`}>Expected: {expect}</p>}
        <div className="flex flex-wrap items-center gap-4">
          {CANDIDATES.map((m) => (
            <Toggle key={m} checked={selected[m] && available(m)} disabled={running || !available(m)} onChange={(v) => setSelected((s) => ({ ...s, [m]: v }))}>
              {label(m)}
              {TEXT_ONLY.includes(m) && image && <span className={muted}>(text only)</span>}
              {m === "brain" && brain.state === "down" && <span className={muted}>(not reachable)</span>}
            </Toggle>
          ))}
          <Toggle checked={brainThinks} disabled={running || !usable("brain")} onChange={setBrainThinks}>
            <span className={muted}>{brain.label} thinks first</span>
          </Toggle>
          {running ? (
            <button className={`${primaryButton} ml-auto`} onClick={() => abort.current?.abort()}>
              Stop
            </button>
          ) : (
            <button className={`${primaryButton} ml-auto`} disabled={!prompt.trim() || !CANDIDATES.some(usable)} onClick={() => void run()}>
              Run
            </button>
          )}
        </div>
      </Section>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {runs.map((r) => (
          <Section
            key={r.model}
            title={label(r.model)}
            aside={
              <span className={`text-xs ${muted}`}>
                {r.state === "done"
                  ? `${seconds(r.ms ?? 0)} · ${r.tokens} tokens`
                  : r.state === "running"
                    ? "running…"
                    : r.state === "waiting"
                      ? "queued"
                      : "failed"}
              </span>
            }
          >
            {r.error && <p className="text-sm text-red-600">{r.error}</p>}
            <p className="whitespace-pre-wrap">
              {r.text ? <Rich text={r.text} /> : r.state === "running" && r.reasoning ? <span className={muted}>thinking…</span> : null}
            </p>
            {r.reasoning && (
              <details className="text-xs" open={r.state === "running" && !r.text}>
                <summary className={`cursor-pointer ${muted}`}>Reasoning ({r.reasoning.length} chars)</summary>
                <pre className={`mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap ${muted}`}>{r.reasoning}</pre>
              </details>
            )}
          </Section>
        ))}
      </div>
    </div>
  );
}
