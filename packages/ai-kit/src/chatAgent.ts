/**
 * A text agent over any OpenAI-compatible chat completions server
 * (llama.cpp, Ollama's /v1, colibri, a hosted API). It runs the same tool
 * loop as `createVoiceAgent` and emits the same events, so the two are
 * interchangeable in a UI. The difference: this one keeps the conversation
 * itself (the server is stateless), can change instructions and tools at
 * any time, streams the model's reasoning, and takes text only. For voice,
 * transcribe first (e.g. `openTranscription` in ./speech.ts) and send the
 * transcript.
 *
 * Use it when the brain should be a bigger model than the small realtime
 * ones: in testing, LFM3-Omni-2B heard Swedish well but reasoned and chose
 * tools poorly, while Qwen3.6-35B-A3B got both right.
 */
import { AgentError, runAgentToolCall, type AgentEvent, type ConfirmRequest, type ToolCallRecord, type TurnResult } from "./agent.ts";
import type { ChatClient, ChatMessage } from "./chat.ts";
import { toolOutputForModel, type AnyTool, type ConfirmDecision } from "./tools.ts";

export interface ChatAgentConfig {
  chat: ChatClient;
  instructions?: string;
  tools?: readonly AnyTool[];
  /** Model responses per turn, counting each round of tool calls. Default 6. */
  maxSteps?: number;
  /** Cap on tokens per response, reasoning included. Default 4096. */
  maxTokens?: number;
  temperature?: number;
  /** Extra request fields for every response, e.g. sampling options. Per-turn `extra` overrides them. */
  extra?: Record<string, unknown>;
  /** Decides whether a `confirm: true` tool may run. Without this hook such tools are always declined. */
  confirm?: (request: ConfirmRequest) => Promise<ConfirmDecision> | ConfirmDecision;
  onEvent?: (event: AgentEvent) => void;
}

export interface ChatTurnOptions {
  /** Extra text for the model after the user's message, e.g. "an image is attached". */
  note?: string;
  /** How the user gave this turn. Only reported in `turn.started`. Default "text". */
  input?: "text" | "voice";
  /** Extra request fields for this turn, e.g. `{ reasoning_effort: "medium" }` to make the model think first. */
  extra?: Record<string, unknown>;
}

export interface ChatAgent {
  /** A turn. Resolves when the model has answered (after any tool calls). */
  sendText(text: string, options?: ChatTurnOptions): Promise<TurnResult>;
  /** Stops the running turn: aborts the request and any pending confirmation. */
  cancel(): void;
  /** Takes effect from the next response, also mid-conversation. */
  configure(update: { instructions?: string; tools?: readonly AnyTool[] }): void;
  /** Forgets the conversation (instructions and tools stay). */
  reset(): void;
  /** The conversation so far, without the system message. */
  readonly messages: readonly ChatMessage[];
  readonly busy: boolean;
}

export function createChatAgent(config: ChatAgentConfig): ChatAgent {
  const maxSteps = config.maxSteps ?? 6;
  const emit = (event: AgentEvent) => config.onEvent?.(event);
  let instructions = config.instructions ?? "";
  let tools: readonly AnyTool[] = config.tools ?? [];
  let history: ChatMessage[] = [];
  let turnCounter = 0;
  let running = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let turnAbort: AbortController | null = null;

  async function runTurn(text: string, options: ChatTurnOptions): Promise<TurnResult> {
    const turnId = ++turnCounter;
    const started = performance.now();
    const abort = new AbortController();
    turnAbort = abort;
    emit({ type: "turn.started", turnId, input: options.input ?? "text", text });

    // Work on a copy, so a cancelled or failed turn leaves no half-finished tool exchange behind.
    const messages: ChatMessage[] = [...history, { role: "user", content: options.note ? `${text}\n\n${options.note}` : text }];
    const records: ToolCallRecord[] = [];
    let answer = "";
    let steps = 0;
    let stopped: TurnResult["stopped"] = "done";
    try {
      for (;;) {
        steps++;
        const step = steps;
        const response = await config.chat.complete({
          messages: instructions ? [{ role: "system", content: instructions }, ...messages] : messages,
          tools,
          maxTokens: config.maxTokens ?? 4096,
          temperature: config.temperature,
          signal: abort.signal,
          extra: { ...config.extra, ...options.extra },
          onDelta: (delta) => {
            if (delta.text) emit({ type: "text.delta", turnId, step, delta: delta.text });
            if (delta.reasoning) emit({ type: "reasoning.delta", turnId, step, delta: delta.reasoning });
          },
        });
        answer = response.text;
        messages.push({
          role: "assistant",
          content: response.text || null,
          ...(response.toolCalls.length
            ? {
                tool_calls: response.toolCalls.map((call) => ({
                  id: call.id,
                  type: "function" as const,
                  function: { name: call.name, arguments: call.arguments },
                })),
              }
            : {}),
        });
        if (response.toolCalls.length === 0) break;

        const userMessages: string[] = [];
        for (const call of response.toolCalls) {
          const { outcome } = await runAgentToolCall({ tools, call, turnId, step, signal: abort.signal, confirm: config.confirm, emit, records });
          messages.push({ role: "tool", tool_call_id: call.id, content: toolOutputForModel(outcome) });
          if (outcome.status === "declined" && outcome.userMessage) userMessages.push(outcome.userMessage);
        }
        // After all tool results: chat templates expect them right after the assistant's calls.
        for (const content of userMessages) messages.push({ role: "user", content });
        if (abort.signal.aborted) {
          stopped = "cancelled";
          break;
        }
        if (steps >= maxSteps) {
          stopped = "max_steps";
          break;
        }
      }
      history = messages;
    } catch (error) {
      if (abort.signal.aborted) {
        stopped = "cancelled";
        // Keep what was said: the user's message, and any finished tool exchange before the cancel.
        history = completeExchanges(messages);
      } else {
        const failure = error instanceof Error ? error : new AgentError(String(error));
        emit({ type: "error", error: failure, turnId });
        throw failure;
      }
    } finally {
      if (turnAbort === abort) turnAbort = null;
    }

    const result: TurnResult = { turnId, text: answer, steps, toolCalls: records, stopped, ms: Math.round(performance.now() - started) };
    emit({ type: "turn.finished", result });
    return result;
  }

  return {
    sendText(text, options = {}) {
      running++;
      const next = queue.then(() => runTurn(text, options)).finally(() => running--);
      queue = next.catch(() => {});
      return next;
    },
    cancel() {
      turnAbort?.abort(new AgentError("Turn cancelled"));
    },
    configure(update) {
      if (update.instructions !== undefined) instructions = update.instructions;
      if (update.tools !== undefined) tools = update.tools;
    },
    reset() {
      turnAbort?.abort(new AgentError("Conversation reset"));
      history = [];
    },
    get messages() {
      return history;
    },
    get busy() {
      return running > 0;
    },
  };
}

/** Drops a trailing assistant message whose tool calls didn't all get results. */
function completeExchanges(messages: ChatMessage[]): ChatMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== "assistant" || !message.tool_calls?.length) continue;
    const answered = new Set(messages.slice(i + 1).flatMap((m) => (m.role === "tool" ? [m.tool_call_id] : [])));
    return message.tool_calls.every((call) => answered.has(call.id)) ? messages : messages.slice(0, i);
  }
  return messages;
}
