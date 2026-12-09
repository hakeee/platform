/**
 * A voice-and-text agent over llama.cpp's realtime API (`/v1/realtime`,
 * OpenAI realtime schema), tested with LiquidAI/LFM3-Omni-2B. Turns can
 * be typed (`sendText`) or spoken (`appendAudio` + `endVoiceTurn`), and
 * share one conversation that the server keeps. When the model calls
 * tools, the agent validates the arguments, asks for confirmation where a
 * tool needs it, runs them and sends the results back, until the model
 * answers in text or `maxSteps` is reached.
 *
 * Replies are text only. In testing, asking these models for spoken
 * output stopped them calling tools, and their speech was unreliable
 * (wrong words, sometimes another language), so voice the text yourself
 * (e.g. the browser's speechSynthesis) if you need it spoken.
 */
import { pcm16ToBase64 } from "./speech.ts";
import { executeToolCall, toolOutputForModel, toolParametersSchema, type AnyTool, type ConfirmDecision, type ToolCall, type ToolOutcome } from "./tools.ts";

export interface ConfirmRequest {
  turnId: number;
  call: ToolCall;
  /** The validated arguments. */
  args: unknown;
  /** Aborted if the turn is cancelled while waiting for the answer. */
  signal: AbortSignal;
}

export interface VoiceAgentConfig {
  /** e.g. `http://127.0.0.1:9931`. */
  baseUrl: string;
  /** The model id. Needed when the server runs in router mode with several models. */
  model?: string;
  instructions?: string;
  tools?: readonly AnyTool[];
  /** Sample rate of the PCM you will `appendAudio`. The server resamples it. Defaults to 16000. */
  sampleRate?: number;
  /** Model responses per turn, counting each round of tool calls. Default 6. */
  maxSteps?: number;
  /**
   * Cap on tokens per response. Default 1024. Also a safety net: llama.cpp
   * keeps generating after the socket closes, so a runaway response would
   * otherwise burn CPU until the server restarts.
   */
  maxOutputTokens?: number;
  /** Decides whether a `confirm: true` tool may run. Without this hook such tools are always declined. */
  confirm?: (request: ConfirmRequest) => Promise<ConfirmDecision> | ConfirmDecision;
  onEvent?: (event: AgentEvent) => void;
}

export interface ToolCallRecord {
  call: ToolCall;
  outcome: ToolOutcome;
  ms: number;
}

export interface TurnResult {
  turnId: number;
  /** The model's last text, i.e. its answer. */
  text: string;
  steps: number;
  toolCalls: ToolCallRecord[];
  stopped: "done" | "max_steps" | "cancelled";
  ms: number;
}

export type AgentEvent =
  | { type: "turn.started"; turnId: number; input: "text" | "voice"; text?: string }
  | { type: "text.delta"; turnId: number; step: number; delta: string }
  /** The model's thinking, from chat models that reason before answering (`createChatAgent`). */
  | { type: "reasoning.delta"; turnId: number; step: number; delta: string }
  | { type: "tool.called"; turnId: number; step: number; call: ToolCall }
  | { type: "tool.confirming"; turnId: number; call: ToolCall; args: unknown }
  | { type: "tool.running"; turnId: number; call: ToolCall; args: unknown }
  | { type: "tool.progress"; turnId: number; call: ToolCall; update: string }
  | { type: "tool.finished"; turnId: number; call: ToolCall; outcome: ToolOutcome; ms: number }
  | { type: "turn.finished"; result: TurnResult }
  | { type: "error"; error: Error; turnId?: number };

export interface VoiceAgent {
  /** A typed turn. Resolves when the model has answered (after any tool calls). */
  sendText(text: string, options?: TurnOptions): Promise<TurnResult>;
  /** Streams PCM16 mono audio for the next voice turn. */
  appendAudio(pcm: Int16Array | Uint8Array): void;
  /**
   * Ends the voice turn: the audio sent since the last one becomes the
   * user's message. `note` is added after it as text, e.g. to say an image
   * is attached.
   */
  endVoiceTurn(options?: TurnOptions): Promise<TurnResult>;
  /** Drops audio appended since the last voice turn, e.g. when only silence was recorded. */
  discardAudio(): void;
  /** Stops the running turn: cancels the model's response and any pending confirmation. */
  cancel(): void;
  /**
   * Changes the input sample rate at any time. Instructions and tools can
   * only change before the first message or audio (llama.cpp rejects it
   * after that), so this rejects then: start a new agent instead.
   */
  configure(update: { instructions?: string; tools?: readonly AnyTool[]; sampleRate?: number }): Promise<void>;
  readonly busy: boolean;
  close(): void;
}

export interface TurnOptions {
  /**
   * Extra text for the model after the user's message, e.g. "an image is
   * attached", or a specialist's answer to pass on. (llama.cpp ignores
   * `tool_choice: "required"` often enough, and rejects client-made
   * function calls, so a note is the reliable way to hand over a result
   * you fetched yourself.)
   */
  note?: string;
}

export class AgentError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AgentError";
  }
}

type RealtimeItem = {
  type?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  content?: { type?: string; text?: string }[];
};

type ServerEvent = {
  type: string;
  delta?: string;
  item?: RealtimeItem;
  response?: { status?: string; output?: RealtimeItem[] };
  error?: { message?: string };
};

type ResponseResult = { text: string; calls: ToolCall[]; status: string };

export function createVoiceAgent(config: VoiceAgentConfig): Promise<VoiceAgent> {
  const base = config.baseUrl.replace(/\/+$/, "");
  const query = config.model ? `?${new URLSearchParams({ model: config.model })}` : "";
  const ws = new WebSocket(`${base.replace(/^http/, "ws")}/v1/realtime${query}`);
  const maxSteps = config.maxSteps ?? 6;
  const emit = (event: AgentEvent) => config.onEvent?.(event);

  let tools: readonly AnyTool[] = config.tools ?? [];
  let instructions = config.instructions ?? "";
  let sampleRate = config.sampleRate;
  let closed = false;
  let conversationStarted = false; // after the first message or audio, instructions and tools are fixed
  let turnCounter = 0;
  let running = 0; // queued or running turns
  let queue: Promise<unknown> = Promise.resolve();
  let turnAbort: AbortController | null = null;

  // The response being generated, and session.updated waiters (in order).
  let current: { turnId: number; step: number; text: string; calls: ToolCall[]; resolve: (r: ResponseResult) => void; reject: (e: Error) => void } | null =
    null;
  const awaitingUpdate: { resolve: () => void; reject: (e: Error) => void }[] = [];

  function send(event: Record<string, unknown>) {
    if (closed) throw new AgentError("Agent session is closed");
    ws.send(JSON.stringify(event));
  }

  /** Sends the given parts of the session config (all of it at start). */
  function sessionUpdate(parts: { setup?: boolean; audio?: boolean }): Promise<void> {
    return new Promise((resolve, reject) => {
      awaitingUpdate.push({ resolve, reject });
      try {
        send({
          type: "session.update",
          session: {
            type: "realtime",
            ...(parts.setup
              ? {
                  instructions,
                  output_modalities: ["text"],
                  max_output_tokens: config.maxOutputTokens ?? 1024,
                  tools: tools.map((tool) => ({ type: "function", name: tool.name, description: tool.description, parameters: toolParametersSchema(tool) })),
                }
              : {}),
            ...(parts.audio && sampleRate ? { audio: { input: { format: { type: "audio/pcm", rate: sampleRate } } } } : {}),
          },
        });
      } catch (error) {
        awaitingUpdate.pop();
        reject(error as Error);
      }
    });
  }

  function failAll(error: Error) {
    current?.reject(error);
    current = null;
    for (const waiter of awaitingUpdate.splice(0)) waiter.reject(error);
    turnAbort?.abort(error);
  }

  function requestResponse(turnId: number, step: number): Promise<ResponseResult> {
    return new Promise((resolve, reject) => {
      current = { turnId, step, text: "", calls: [], resolve, reject };
      try {
        send({ type: "response.create" });
      } catch (error) {
        current = null;
        reject(error as Error);
      }
    });
  }

  async function runTurn(input: "text" | "voice", text: string | undefined, options: TurnOptions = {}): Promise<TurnResult> {
    const turnId = ++turnCounter;
    const started = performance.now();
    const abort = new AbortController();
    turnAbort = abort;
    emit({ type: "turn.started", turnId, input, text });

    const records: ToolCallRecord[] = [];
    let answer = "";
    let steps = 0;
    let stopped: TurnResult["stopped"] = "done";
    try {
      conversationStarted = true;
      if (input === "text") {
        const content = [{ type: "input_text", text }, ...(options.note ? [{ type: "input_text", text: options.note }] : [])];
        send({ type: "conversation.item.create", item: { type: "message", role: "user", content } });
      }
      for (;;) {
        steps++;
        const response = await requestResponse(turnId, steps);
        answer = response.text;
        if (abort.signal.aborted || response.status === "cancelled") {
          stopped = "cancelled";
          break;
        }
        if (response.calls.length === 0) break;

        for (const call of response.calls) {
          const { outcome } = await runAgentToolCall({ tools, call, turnId, step: steps, signal: abort.signal, confirm: config.confirm, emit, records });
          send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: call.id, output: toolOutputForModel(outcome) } });
          if (outcome.status === "declined" && outcome.userMessage) {
            send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: outcome.userMessage }] } });
          }
        }
        if (abort.signal.aborted) {
          stopped = "cancelled";
          break;
        }
        if (steps >= maxSteps) {
          stopped = "max_steps";
          break;
        }
      }
    } catch (error) {
      const failure = error instanceof Error ? error : new AgentError(String(error));
      emit({ type: "error", error: failure, turnId });
      throw failure;
    } finally {
      if (turnAbort === abort) turnAbort = null;
    }

    const result: TurnResult = { turnId, text: answer, steps, toolCalls: records, stopped, ms: Math.round(performance.now() - started) };
    emit({ type: "turn.finished", result });
    return result;
  }

  function enqueue(turn: () => Promise<TurnResult>): Promise<TurnResult> {
    running++;
    const next = queue.then(turn).finally(() => running--);
    queue = next.catch(() => {});
    return next;
  }

  const agent: VoiceAgent = {
    sendText(text, options = {}) {
      if (closed) return Promise.reject(new AgentError("Agent session is closed"));
      return enqueue(() => runTurn("text", text, options));
    },
    appendAudio(pcm) {
      if (pcm.length === 0) return;
      send({ type: "input_audio_buffer.append", audio: pcm16ToBase64(pcm) });
      conversationStarted = true;
    },
    endVoiceTurn(options = {}) {
      try {
        // Committed now, so audio for a later turn can't merge into it while an earlier turn runs.
        send({ type: "input_audio_buffer.commit" });
        if (options.note) {
          send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: options.note }] } });
        }
      } catch (error) {
        return Promise.reject(error);
      }
      return enqueue(() => runTurn("voice", undefined));
    },
    discardAudio() {
      send({ type: "input_audio_buffer.clear" });
    },
    cancel() {
      if (!turnAbort) return;
      turnAbort.abort(new AgentError("Turn cancelled"));
      if (current) send({ type: "response.cancel" });
    },
    configure(update) {
      const setup = update.instructions !== undefined || update.tools !== undefined;
      if (setup && conversationStarted) {
        return Promise.reject(new AgentError("Instructions and tools can't change once the conversation has started; start a new agent"));
      }
      if (update.instructions !== undefined) instructions = update.instructions;
      if (update.tools !== undefined) tools = update.tools;
      if (update.sampleRate !== undefined) sampleRate = update.sampleRate;
      return sessionUpdate({ setup, audio: update.sampleRate !== undefined });
    },
    get busy() {
      return running > 0;
    },
    close() {
      if (closed) return;
      // The server keeps generating after the socket closes, so stop a running response first.
      if (current) send({ type: "response.cancel" });
      closed = true;
      ws.close();
      failAll(new AgentError("Agent session closed"));
    },
  };

  return new Promise<VoiceAgent>((resolve, reject) => {
    let ready = false;

    ws.addEventListener("message", (message: MessageEvent) => {
      let event: ServerEvent;
      try {
        event = JSON.parse(String(message.data)) as ServerEvent;
      } catch {
        return;
      }
      switch (event.type) {
        case "session.created":
          if (!ready) {
            sessionUpdate({ setup: true, audio: true }).then(
              () => {
                ready = true;
                resolve(agent);
              },
              (error: Error) => {
                reject(error);
                agent.close();
              },
            );
          }
          break;
        case "session.updated":
          awaitingUpdate.shift()?.resolve();
          break;
        case "response.output_text.delta":
          if (current && event.delta) {
            current.text += event.delta;
            emit({ type: "text.delta", turnId: current.turnId, step: current.step, delta: event.delta });
          }
          break;
        case "response.output_item.done":
          if (current && event.item?.type === "function_call") addCall(current.calls, event.item);
          break;
        case "response.done": {
          if (!current) break;
          const { resolve: done, calls } = current;
          let text = current.text;
          for (const item of event.response?.output ?? []) {
            if (item.type === "function_call") addCall(calls, item);
            if (item.type === "message") {
              const full = (item.content ?? [])
                .filter((part) => part.type === "output_text")
                .map((part) => part.text ?? "")
                .join("");
              if (full) text = full;
            }
          }
          current = null;
          done({ text: text.trim(), calls, status: event.response?.status ?? "completed" });
          break;
        }
        case "error": {
          const error = new AgentError(event.error?.message ?? "Unknown realtime server error");
          if (awaitingUpdate.length > 0) awaitingUpdate.shift()!.reject(error);
          else if (current) {
            current.reject(error);
            current = null;
          } else emit({ type: "error", error });
          break;
        }
      }
    });

    ws.addEventListener("error", () => {
      const error = new AgentError(`WebSocket error talking to ${base}/v1/realtime`);
      if (!ready) reject(error);
      else emit({ type: "error", error });
    });

    ws.addEventListener("close", () => {
      closed = true;
      const error = new AgentError(ready ? "Agent session closed by the server" : "WebSocket closed before the session started");
      failAll(error);
      if (!ready) reject(error);
    });
  });
}

/**
 * Runs one tool call for an agent turn: emits tool.called, asks for
 * confirmation where needed, runs it, emits tool.finished and records it.
 * Shared by the realtime and the chat agent. Never throws.
 */
export async function runAgentToolCall(options: {
  tools: readonly AnyTool[];
  call: ToolCall;
  turnId: number;
  step: number;
  signal: AbortSignal;
  confirm?: (request: ConfirmRequest) => Promise<ConfirmDecision> | ConfirmDecision;
  emit: (event: AgentEvent) => void;
  records: ToolCallRecord[];
}): Promise<ToolCallRecord> {
  const { tools, call, turnId, signal, emit } = options;
  emit({ type: "tool.called", turnId, step: options.step, call });
  const started = performance.now();
  const outcome: ToolOutcome = signal.aborted
    ? { status: "declined", error: "The user cancelled this turn." }
    : await executeToolCall(tools, call, {
        signal,
        confirm: (_call, args) => {
          emit({ type: "tool.confirming", turnId, call, args });
          return options.confirm ? options.confirm({ turnId, call, args, signal }) : false;
        },
        onStart: (args) => emit({ type: "tool.running", turnId, call, args }),
        progress: (update) => emit({ type: "tool.progress", turnId, call, update }),
      });
  const record = { call, outcome, ms: Math.round(performance.now() - started) };
  options.records.push(record);
  emit({ type: "tool.finished", turnId, call, outcome, ms: record.ms });
  return record;
}

function addCall(calls: ToolCall[], item: RealtimeItem) {
  if (!item.call_id || !item.name || calls.some((call) => call.id === item.call_id)) return;
  calls.push({ id: item.call_id, name: item.name, arguments: item.arguments ?? "" });
}
