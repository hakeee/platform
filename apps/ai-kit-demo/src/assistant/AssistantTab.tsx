import { useEffect, useRef, useState } from "react";
import { readAsDataUrl, sampleImage, type Brain } from "../llama";
import { field, LevelMeter, muted, primaryButton, Rich, secondaryButton, Section, seconds, Toggle } from "../ui";
import { RouteCard, ToolCard } from "./ToolCard";
import { useAssistant, type BrainChoice, type Entry, type Language, type Thinking } from "./useAssistant";

const EXAMPLES: Record<Language, { text: string; image?: string; shows: string }[]> = {
  sv: [
    { text: "Hur blir vädret i Göteborg i morgon?", shows: "tool call" },
    { text: "Kolla vädret i Malmö i morgon. Om det blir regn, sätt en påminnelse 07:15 om paraply.", shows: "chained tools + confirmation" },
    { text: "Sätt en påminnelse halv åtta om att ringa mamma.", shows: 'confirmation (try "nej, klockan sju istället")' },
    { text: "Lägg till mjölk, ägg och kaffe på inköpslistan.", shows: "array arguments" },
    { text: "Vad blir totalsumman på kvittot?", image: "receipt.png", shows: "vision specialist" },
    { text: "Hur många blå fyrkanter och gröna trianglar finns det?", image: "shapes.png", shows: "vision specialist" },
    {
      text: "Jag har tre möten på 45 minuter med 10 minuters paus emellan. Det första börjar 13:20. När slutar det sista?",
      shows: 'reasoning (d1 routes it to "think")',
    },
    {
      text: "Jag vill vara framme i Lund 09:10. Tåget tar 50 minuter och jag behöver 15 minuter till stationen. När ska jag gå hemifrån? Sätt en påminnelse då.",
      shows: "reasoning, then a tool",
    },
    { text: "Vilka påminnelser har jag? Ta bort den om paraply.", shows: "list + delete with confirmation" },
  ],
  en: [
    { text: "What's the weather in Gothenburg tomorrow?", shows: "tool call" },
    { text: "Check the weather in Malmö tomorrow. If it rains, set a reminder at 07:15 about an umbrella.", shows: "chained tools + confirmation" },
    { text: "Remind me at half past seven to call mum.", shows: 'confirmation (try "no, make it seven")' },
    { text: "Add milk, eggs and coffee to the shopping list.", shows: "array arguments" },
    { text: "What is the total on the receipt?", image: "receipt.png", shows: "vision specialist" },
    { text: "How many blue squares and green triangles are there?", image: "shapes.png", shows: "vision specialist" },
    {
      text: "I have three 45-minute meetings with 10-minute breaks between them. The first starts at 13:20. When does the last one end?",
      shows: 'reasoning (d1 routes it to "think")',
    },
    {
      text: "I want to be in Lund at 09:10. The train takes 50 minutes and I need 15 minutes to get to the station. When should I leave home? Set a reminder then.",
      shows: "reasoning, then a tool",
    },
    { text: "Which reminders do I have? Delete the umbrella one.", shows: "list + delete with confirmation" },
  ],
};

export function AssistantTab({ router, brain }: { router: boolean; brain: Brain }) {
  const a = useAssistant(router, brain);
  const big = a.activeBrain === "big";
  const [draft, setDraft] = useState("");
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" });
  }, [a.entries]);

  // Space bar = push to talk, when not typing.
  useEffect(() => {
    // Typing in a text field keeps its space; on checkboxes and buttons, space means talk.
    const typing = (e: KeyboardEvent) =>
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLSelectElement ||
      (e.target instanceof HTMLInputElement && !["checkbox", "radio", "button", "file"].includes(e.target.type));
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || typing(e)) return;
      e.preventDefault();
      void a.startTalk();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "Space" || typing(e)) return;
      e.preventDefault();
      void a.endTalk();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [a]);

  const send = () => {
    const text = draft;
    setDraft("");
    void a.sendText(text);
  };
  const set = <K extends keyof typeof a.settings>(key: K, value: (typeof a.settings)[K]) => a.setSettings((s) => ({ ...s, [key]: value }));
  const confirming = a.pendingConfirm !== null;
  const inputLocked = a.busy && !confirming;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
      <div className="flex min-w-0 flex-col gap-4">
        <Section
          title="Assistant"
          aside={
            <span className={`text-xs ${muted}`}>
              {big
                ? `Omni listens, ${brain.label} thinks`
                : a.connection === "ready"
                  ? "LFM3-Omni-2B session open"
                  : a.connection === "connecting"
                    ? "connecting…"
                    : a.connection === "failed"
                      ? "connection failed"
                      : "connects on first message"}
            </span>
          }
        >
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <label
              className="flex items-center gap-2 text-sm"
              title="Omni alone hears audio directly. The bigger model gets Omni's transcript and does the reasoning and tool calls."
            >
              Brain
              <select className={field} value={a.settings.brain} onChange={(e) => set("brain", e.target.value as BrainChoice)}>
                <option value="big" disabled={brain.state !== "up"}>
                  {brain.label}
                  {brain.state === "down" ? " (not reachable)" : ""}
                </option>
                <option value="omni">LFM3-Omni-2B alone</option>
              </select>
            </label>
            {big && (
              <label
                className="flex items-center gap-2 text-sm"
                title="Thinking makes the answer slower (about 10 s) and more often right on numbers, times and planning."
              >
                Thinking
                <select className={field} value={a.settings.thinking} onChange={(e) => set("thinking", e.target.value as Thinking)}>
                  <option value="auto">d1 decides</option>
                  <option value="always">always</option>
                  <option value="never">never</option>
                </select>
              </label>
            )}
            <label className="flex items-center gap-2 text-sm">
              Language
              <select className={field} value={a.settings.language} onChange={(e) => set("language", e.target.value as Language)}>
                <option value="sv">Svenska</option>
                <option value="en">English</option>
              </select>
            </label>
            <Toggle checked={big || a.settings.showTranscript} disabled={big} onChange={(v) => set("showTranscript", v)}>
              Show voice transcript{big && <span className={muted}> (always: it is the message)</span>}
            </Toggle>
            <Toggle checked={a.settings.specialists} onChange={(v) => set("specialists", v)}>
              {big ? "Vision model" : "Specialist models"}
            </Toggle>
            {!big && (
              <Toggle checked={a.settings.route} disabled={!a.settings.specialists} onChange={(v) => set("route", v)}>
                Route with d1
              </Toggle>
            )}
            <Toggle checked={a.settings.speakReplies} onChange={(v) => set("speakReplies", v)}>
              Speak replies
            </Toggle>
            <Toggle checked={a.settings.autoSend} onChange={(v) => set("autoSend", v)}>
              Send voice on pause
            </Toggle>
          </div>

          <div ref={log} className="flex h-[32rem] flex-col gap-3 overflow-y-auto rounded-md bg-neutral-100 p-3 dark:bg-neutral-900">
            {a.entries.length === 0 && (
              <p className={`text-sm ${muted}`}>Type, or hold the mic button (or the space bar) and talk. Try the examples on the right.</p>
            )}
            {a.entries.map((entry) => (
              <EntryView key={entry.id} entry={entry} pending={a.pendingConfirm === entry.id} onDecide={a.decide} />
            ))}
            {a.busy && !confirming && <p className={`text-sm ${muted}`}>…</p>}
          </div>

          {a.error && <p className="text-sm text-red-600">{a.error}</p>}
          {confirming && (
            <p className="text-sm text-amber-700 dark:text-amber-400">
              Waiting for your OK: use the buttons, or type or say your answer ("ja", "nej", "ändra till sju") and d1 reads it.
            </p>
          )}

          {a.image && (
            <div className="flex items-center gap-3 text-sm">
              <img src={a.image} alt="attached" className="h-14 rounded border border-neutral-300 dark:border-neutral-700" />
              <span className={muted}>
                {a.settings.specialists
                  ? `Attached. ${big ? brain.label : "Omni"} can't see it, so it asks the vision model.`
                  : "Attached, but the vision model is off, so nobody can see it."}
              </span>
              <button className="underline" onClick={() => a.setImage(undefined)}>
                Remove
              </button>
            </div>
          )}

          <div className="flex items-end gap-2">
            <textarea
              className={`${field} min-h-10 flex-1 resize-y py-2`}
              rows={1}
              placeholder={confirming ? "Answer the confirmation…" : "Message"}
              value={draft}
              disabled={inputLocked}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              onPaste={(e) => {
                const file = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
                if (file) void readAsDataUrl(file).then(a.setImage);
              }}
            />
            <label className={`${secondaryButton} cursor-pointer`} title="Attach an image">
              🖼
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void readAsDataUrl(file).then(a.setImage);
                  e.target.value = "";
                }}
              />
            </label>
            <button
              className={`${secondaryButton} select-none ${a.talking ? "bg-red-600 text-white hover:bg-red-600 dark:hover:bg-red-600" : ""}`}
              title="Hold to talk (or hold the space bar)"
              disabled={inputLocked || a.mic === "starting"}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                void a.startTalk();
              }}
              onPointerUp={() => void a.endTalk()}
              onPointerCancel={() => void a.endTalk()}
            >
              {a.mic === "starting" ? "…" : a.talking ? "● Listening" : "🎤 Hold"}
            </button>
            {a.busy && !confirming ? (
              <button className={primaryButton} onClick={a.cancel}>
                Stop
              </button>
            ) : (
              <button className={primaryButton} disabled={!draft.trim() || inputLocked} onClick={send}>
                Send
              </button>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs">
            {a.mic === "on" ? (
              <>
                <span className={muted}>Mic on</span>
                <LevelMeter level={a.level} threshold={0.01} />
                <button className="underline" onClick={() => void a.micOff()}>
                  Turn mic off
                </button>
              </>
            ) : (
              <span className={muted}>The mic opens on first use and stays open until you turn it off.</span>
            )}
            <button className="ml-auto underline" onClick={a.reset}>
              New conversation
            </button>
          </div>
        </Section>
      </div>

      <aside className="flex flex-col gap-4">
        <Section title="Try">
          <ul className="flex flex-col gap-2 text-sm">
            {EXAMPLES[a.settings.language].map((example) => (
              <li key={example.text}>
                <button
                  className="text-left hover:underline disabled:opacity-50"
                  disabled={inputLocked || confirming}
                  onClick={async () => {
                    a.setImage(example.image ? await sampleImage(example.image) : undefined);
                    setDraft(example.text);
                  }}
                >
                  {example.image && "🖼 "}
                  {example.text}
                </button>
                <div className={`text-xs ${muted}`}>{example.shows}</div>
              </li>
            ))}
          </ul>
          <p className={`text-xs ${muted}`}>Examples fill the message box; images come from public/samples.</p>
        </Section>
        <Section title="Reminders">
          {a.reminders.length === 0 ? (
            <p className={`text-sm ${muted}`}>None yet.</p>
          ) : (
            <ul className="text-sm">
              {a.reminders.map((r) => (
                <li key={r.id}>
                  <span className="font-mono">#{r.id}</span> {r.day === "tomorrow" ? "tomorrow " : ""}
                  {r.time} {r.text}
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section
          title="Shopping list"
          aside={
            a.shopping.length > 0 && (
              <button className="text-xs underline" onClick={a.clearShopping}>
                Clear
              </button>
            )
          }
        >
          {a.shopping.length === 0 ? (
            <p className={`text-sm ${muted}`}>Empty.</p>
          ) : (
            <ul className="list-disc pl-5 text-sm">
              {a.shopping.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </Section>
      </aside>
    </div>
  );
}

function EntryView({ entry, pending, onDecide }: { entry: Entry; pending: boolean; onDecide: (approved: boolean) => void }) {
  switch (entry.kind) {
    case "user":
      return (
        <div className="ml-auto flex max-w-[80%] flex-col items-end gap-1">
          {entry.image && <img src={entry.image} alt="" className="h-20 rounded" />}
          <div className="rounded-lg bg-blue-600 px-3 py-2 text-white">
            {entry.input === "text" ? (
              entry.text
            ) : (
              <span>
                🎤 {entry.seconds > 0 ? `${entry.seconds.toFixed(1)} s` : "listening…"}
                {entry.transcript === null && <span className="opacity-70"> · transcribing…</span>}
                {entry.transcript && <span className="block italic opacity-90">“{entry.transcript}”</span>}
              </span>
            )}
          </div>
        </div>
      );
    case "assistant":
      return (
        <div className="flex max-w-[85%] flex-col gap-1 rounded-lg bg-white px-3 py-2 dark:bg-neutral-800">
          {entry.reasoning && (
            <details className="text-xs" open={!entry.done && !entry.text.trim()}>
              <summary className={`cursor-pointer ${muted}`}>
                {!entry.done && !entry.text.trim() ? "Thinking…" : `Thought (${entry.reasoning.length} chars)`}
              </summary>
              <pre className={`mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap ${muted}`}>{entry.reasoning}</pre>
            </details>
          )}
          {entry.text.trim() && (
            <div className="whitespace-pre-wrap">
              <Rich text={entry.text.trim()} />
            </div>
          )}
        </div>
      );
    case "tool":
      return <ToolCard entry={entry} pending={pending} onDecide={onDecide} />;
    case "route":
      return <RouteCard entry={entry} />;
    case "note":
      return <p className={`text-sm ${entry.tone === "error" ? "text-red-600" : muted}`}>{entry.text}</p>;
    case "turn":
      return (
        <p className={`text-center text-xs ${muted}`}>
          {seconds(entry.ms)} · {entry.steps} {entry.steps === 1 ? "step" : "steps"}
          {entry.stopped !== "done" && ` · ${entry.stopped.replace("_", " ")}`}
        </p>
      );
  }
}
