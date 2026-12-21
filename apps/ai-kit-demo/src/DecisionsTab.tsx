import { useMemo, useState } from "react";
import { confirmationVerdicts, createDecisionClient, type DecisionQuestion } from "@hakeee/ai-kit";
import { LLAMA_BASE, MODELS } from "./llama";
import { field, muted, primaryButton, ProbabilityBar, secondaryButton, Section, seconds } from "./ui";

type Questions = Record<string, DecisionQuestion>;

const PRESETS: { label: string; state: string; questions: Questions }[] = [
  {
    label: "Confirm an action",
    state: 'The assistant asked the user for permission: "Set a reminder at 07:30: Call mum"\nThe user replied: "nej, klockan sju istället"',
    questions: {
      verdict: { type: "choice", instructions: "How did the user respond to the request for permission?", criteria: { ...confirmationVerdicts } },
      polite: { type: "noul", instructions: "Is the reply polite?" },
    },
  },
  {
    label: "Route a request",
    state: 'User: "Jag har tre möten på 45 minuter med 10 minuters paus. Det första börjar 13:20. När slutar det sista?"\nAttachments: none',
    questions: {
      route: {
        type: "choice",
        instructions: "Which model should handle this request?",
        criteria: {
          fast: "Small talk, simple facts, or a direct action such as setting a reminder.",
          think: "Needs careful reasoning: arithmetic, times and dates, planning.",
          vision: "Is about an attached image.",
        },
      },
    },
  },
  {
    label: "Triage a message",
    state: 'Message from a customer: "Hej! Min beställning #4411 kom fram trasig och jag behöver den till på lördag. Kan ni skicka en ny?"',
    questions: {
      topic: {
        type: "choice",
        instructions: "What is the message mainly about?",
        criteria: {
          delivery: "Shipping, delays or damaged goods.",
          billing: "Payments, invoices, refunds.",
          product: "How a product works.",
          other: "Anything else.",
        },
      },
      urgent: { type: "noul", instructions: "Does the customer need an answer within a day or two?" },
      angry: { type: "noul", instructions: "Is the customer angry?" },
    },
  },
];

type Answer = { type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number } | { type: "noul"; noul: number };

export function DecisionsTab({ router }: { router: boolean }) {
  const decider = useMemo(() => createDecisionClient({ baseUrl: LLAMA_BASE, model: router ? MODELS.decider : undefined }), [router]);
  const [state, setState] = useState(PRESETS[0]!.state);
  const [questionsJson, setQuestionsJson] = useState(JSON.stringify(PRESETS[0]!.questions, null, 2));
  const [result, setResult] = useState<{ answers: Record<string, Answer>; ms: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setError(null);
    setResult(null);
    let questions: Questions;
    try {
      questions = JSON.parse(questionsJson) as Questions;
    } catch (e) {
      setError(`Questions are not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setBusy(true);
    try {
      const { answers, ms } = await decider.decide(state, questions);
      setResult({ answers: answers as Record<string, Answer>, ms });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Section title="d1-2B decisions">
        <p className={`text-sm ${muted}`}>
          d1 doesn't write text. It scores a situation against the questions you give it and returns probabilities, so the answer is always one of your options,
          with a confidence. <code>choice</code> picks one of the criteria, <code>noul</code> is the probability of yes.
        </p>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              className={secondaryButton}
              disabled={busy}
              onClick={() => {
                setState(preset.state);
                setQuestionsJson(JSON.stringify(preset.questions, null, 2));
                setResult(null);
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <label className="flex flex-col gap-1 text-sm">
          State (the situation)
          <textarea className={`${field} py-2`} rows={4} value={state} onChange={(e) => setState(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Questions (JSON, keyed by name)
          <textarea className={`${field} py-2 font-mono text-xs`} rows={14} value={questionsJson} onChange={(e) => setQuestionsJson(e.target.value)} />
        </label>
        <button className={`${primaryButton} self-start`} disabled={busy} onClick={() => void run()}>
          {busy ? "Deciding…" : "Decide"}
        </button>
      </Section>

      <Section title="Answers" aside={result && <span className={`text-xs ${muted}`}>{seconds(result.ms)}</span>}>
        {error && <p className="text-sm text-red-600">{error}</p>}
        {!result && !error && <p className={`text-sm ${muted}`}>Pick a preset, edit it if you like, and press Decide.</p>}
        {result &&
          Object.entries(result.answers).map(([name, answer]) => (
            <div key={name} className="flex flex-col gap-1">
              <div className="text-sm">
                <span className="font-mono font-medium">{name}</span>{" "}
                {answer.type === "choice" ? (
                  <span>
                    → <b>{answer.choice}</b> <span className={muted}>({(answer.confidence * 100).toFixed(0)}% confident)</span>
                  </span>
                ) : (
                  <span>
                    → <b>{answer.noul >= 0.5 ? "yes" : "no"}</b>
                  </span>
                )}
              </div>
              {answer.type === "choice" ? (
                Object.entries(answer.probabilities).map(([option, p]) => (
                  <ProbabilityBar key={option} label={option} value={p} highlight={option === answer.choice} />
                ))
              ) : (
                <ProbabilityBar label="yes" value={answer.noul} highlight />
              )}
            </div>
          ))}
      </Section>
    </div>
  );
}
