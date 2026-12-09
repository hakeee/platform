/**
 * Decisions with LiquidAI's d1 models, via llama.cpp's `POST /v1/systemone`.
 * d1 doesn't write text: it scores a situation (`state`) against named
 * questions and returns probabilities, so the answer is always one of the
 * options you gave and comes with a confidence. Nothing touches disk.
 */

export interface DecisionClientConfig {
  /** e.g. `http://127.0.0.1:9931`. */
  baseUrl: string;
  /** The model id. Needed when the server runs in router mode with several models. */
  model?: string;
}

export type DecisionQuestion =
  /** Pick one option. `criteria` maps each option to a description of when it applies. */
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  /** A yes/no question answered with the probability of "yes" (0..1). */
  | { type: "noul"; instructions: string };

export type DecisionAnswer<Q extends DecisionQuestion> = Q extends { type: "choice"; criteria: infer C }
  ? { type: "choice"; choice: keyof C & string; probabilities: Record<keyof C & string, number>; confidence: number }
  : { type: "noul"; noul: number };

export type DecisionAnswers<Q extends Record<string, DecisionQuestion>> = { [K in keyof Q]: DecisionAnswer<Q[K]> };

export function createDecisionClient(config: DecisionClientConfig) {
  const base = config.baseUrl.replace(/\/+$/, "");

  /** Answers several questions about one state in a single pass. */
  async function decide<const Q extends Record<string, DecisionQuestion>>(
    state: string,
    questions: Q,
    options: { signal?: AbortSignal } = {},
  ): Promise<{ answers: DecisionAnswers<Q>; ms: number }> {
    const started = performance.now();
    const response = await fetch(`${base}/v1/systemone`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: options.signal,
      body: JSON.stringify({ ...(config.model ? { model: config.model } : {}), state, questions }),
    });
    if (!response.ok) {
      throw new Error(`Decision request failed: ${response.status} ${await response.text().catch(() => "")}`.trim());
    }
    const data = (await response.json()) as { answers?: Record<string, unknown> };
    for (const name of Object.keys(questions)) {
      if (!data.answers?.[name]) throw new Error(`Decision response has no answer for "${name}"`);
    }
    return { answers: data.answers as DecisionAnswers<Q>, ms: Math.round(performance.now() - started) };
  }

  /** Picks one of `criteria`'s keys for `state`. */
  async function choose<const C extends Record<string, string>>(state: string, instructions: string, criteria: C, options?: { signal?: AbortSignal }) {
    const { answers, ms } = await decide(state, { answer: { type: "choice", instructions, criteria } }, options);
    return { ...(answers.answer as DecisionAnswer<{ type: "choice"; instructions: string; criteria: C }>), ms };
  }

  /** The probability (0..1) that the answer to a yes/no question about `state` is yes. */
  async function probability(state: string, instructions: string, options?: { signal?: AbortSignal }): Promise<number> {
    const { answers } = await decide(state, { answer: { type: "noul", instructions } }, options);
    return answers.answer.noul;
  }

  return { decide, choose, probability };
}

export type DecisionClient = ReturnType<typeof createDecisionClient>;
