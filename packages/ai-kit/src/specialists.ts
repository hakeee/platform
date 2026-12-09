/**
 * Specialist models wrapped as tools for a fast front-end model, plus a
 * d1-based reader for spoken or typed confirmations. Measured on CPU:
 * LFM3-Omni-2B answers in about a second but got a receipt total, a shape
 * count and a time calculation wrong; LFM3-VL-2B and LFM3-1.7B think
 * first and got them right in 8-25 s. As tools, the front-end model only
 * pays that cost when it decides a question needs it.
 */
import { z } from "zod";
import { userMessage, type ChatClient } from "./chat.ts";
import type { DecisionClient } from "./decision.ts";
import { defineTool } from "./tools.ts";

/** Streams a specialist's thinking and answer into the tool's progress updates. */
function streamInto(progress: (update: string) => void) {
  let reasoning = "";
  let answer = "";
  return (delta: { text?: string; reasoning?: string }) => {
    reasoning += delta.reasoning ?? "";
    answer += delta.text ?? "";
    progress(answer ? answer : `Thinking… ${reasoning.slice(-400)}`);
  };
}

export interface LookAtImageOptions {
  /** A chat client for a vision model, e.g. LiquidAI/LFM3-VL-2B. */
  vision: ChatClient;
  /** The image the user attached (a data URL), or undefined if there is none. */
  getImage: () => string | undefined;
  maxTokens?: number;
}

/** `look_at_image(question)`: the vision model answers a question about the attached image. */
export function lookAtImageTool(options: LookAtImageOptions) {
  return defineTool({
    name: "look_at_image",
    description:
      "Look at the image the user attached and answer a question about it. You cannot see images yourself, so use this for anything about the image: reading text, counting, totals, details.",
    parameters: z.object({ question: z.string().min(1).describe("What to find out from the image, with any context it needs") }),
    async run({ question }, { signal, progress }) {
      const image = options.getImage();
      if (!image) return { error: "The user has not attached an image." };
      const result = await options.vision.complete({
        messages: [userMessage(`${question}\nAnswer briefly.`, [image])],
        maxTokens: options.maxTokens ?? 2048,
        signal,
        onDelta: streamInto(progress),
      });
      return { answer: result.text };
    },
  });
}

export interface ThinkThroughOptions {
  /** A chat client for a reasoning model, e.g. LiquidAI/LFM3-1.7B. */
  thinker: ChatClient;
  maxTokens?: number;
}

/** `think_through(problem)`: a reasoning model works the problem out step by step. */
export function thinkThroughTool(options: ThinkThroughOptions) {
  return defineTool({
    name: "think_through",
    description:
      "Hand a problem that needs careful reasoning to a slower, more careful model: arithmetic, time and date calculations, planning, logic puzzles. Include every fact it needs, since it does not see the conversation.",
    parameters: z.object({ problem: z.string().min(1).describe("The full problem, with all facts and numbers") }),
    async run({ problem }, { signal, progress }) {
      const result = await options.thinker.complete({
        messages: [userMessage(`${problem}\nGive the final answer briefly.`)],
        maxTokens: options.maxTokens ?? 4096,
        signal,
        onDelta: streamInto(progress),
      });
      return { answer: result.text };
    },
  });
}

export const confirmationVerdicts = {
  approve: "The user agrees and wants the action carried out as proposed (e.g. yes, ok, go ahead, sure, do it).",
  decline: "The user refuses or wants to stop (e.g. no, cancel, don't, never mind).",
  change: "The user wants the action changed before it is carried out (e.g. a different time, text or target), or asks a question about it.",
} as const;

export type ConfirmationVerdict = keyof typeof confirmationVerdicts;

/**
 * Reads a free-form reply to "May I do X?" with d1: approve, decline or
 * change. Use it to accept a spoken "ja, kör" as well as buttons. Treat a
 * low-confidence approve as no; in testing d1 read "change the time to
 * seven first" as approval when only offered yes/no, which the separate
 * `change` option is there to catch.
 */
export async function judgeConfirmation(decider: DecisionClient, action: string, reply: string, options?: { signal?: AbortSignal }) {
  const state = `The assistant asked the user for permission: "${action}"\nThe user replied: "${reply}"`;
  return decider.choose(state, "How did the user respond to the request for permission?", confirmationVerdicts, options);
}

export const routes = {
  fast: "Small talk, a simple fact, or a direct action such as checking the weather, setting a reminder or adding to a list.",
  think: "Needs careful reasoning: arithmetic, time or date calculations, planning, comparing numbers.",
  vision: "Asks about an attached image: reading it, counting things in it, or adding up what it shows.",
} as const;

export type Route = keyof typeof routes;

/**
 * Decides with d1 whether a request needs a specialist. The front-end
 * model rarely delegates on its own: in testing LFM3-Omni-2B answered time
 * maths itself, wrongly, even when told to use think_through. So route
 * first, and for `think` or `vision` run the specialist yourself and pass
 * its answer to the agent as the turn's `note`. d1 routed 13 of 13 demo
 * requests correctly.
 */
export async function routeRequest(decider: DecisionClient, request: { text: string; hasImage?: boolean }, options?: { signal?: AbortSignal }) {
  const state = `User request: "${request.text}"\nAttached image: ${request.hasImage ? "yes" : "none"}`;
  return decider.choose(state, "Which kind of model should handle this request?", routes, options);
}
