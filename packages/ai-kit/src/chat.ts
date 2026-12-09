/**
 * Chat completions against a local llama.cpp server (`llama serve`), via
 * the OpenAI-compatible `POST /v1/chat/completions`. Handles text, images
 * (as data URLs), tools, and models that think before answering (their
 * reasoning comes back separately from the answer). Nothing touches disk.
 */
import { toolParametersSchema, type AnyTool, type ToolCall } from "./tools.ts";

export interface ChatClientConfig {
  /** e.g. `http://127.0.0.1:9931`. */
  baseUrl: string;
  /** The model id. Needed when the server runs in router mode with several models. */
  model?: string;
}

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "input_audio"; input_audio: { data: string; format: "wav" | "mp3" } };

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ChatContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ChatOptions {
  messages: ChatMessage[];
  /** Overrides the client's model for this request. */
  model?: string;
  /** Offered to the model; any calls come back in `toolCalls` (they are not run here). */
  tools?: readonly AnyTool[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  /** Streams the answer and the reasoning as they are generated. */
  onDelta?: (delta: { text?: string; reasoning?: string }) => void;
  /** Extra request fields passed through as-is (e.g. llama.cpp sampling options). */
  extra?: Record<string, unknown>;
}

export interface ChatResult {
  text: string;
  /** The model's thinking, for reasoning models. Empty otherwise. */
  reasoning: string;
  toolCalls: ToolCall[];
  usage: { inputTokens: number; outputTokens: number };
  ms: number;
}

/** A user message with images, as data URLs (`data:image/png;base64,...`) or http(s) URLs. */
export function userMessage(text: string, images: readonly string[] = []): ChatMessage {
  if (images.length === 0) return { role: "user", content: text };
  return {
    role: "user",
    content: [...images.map((url): ChatContentPart => ({ type: "image_url", image_url: { url } })), { type: "text", text }],
  };
}

type ResponseMessage = {
  content?: string | null;
  reasoning_content?: string | null;
  tool_calls?: { id?: string; index?: number; function?: { name?: string; arguments?: string } }[];
};
type Usage = { prompt_tokens?: number; completion_tokens?: number };

export function createChatClient(config: ChatClientConfig) {
  const base = config.baseUrl.replace(/\/+$/, "");

  async function complete(options: ChatOptions): Promise<ChatResult> {
    const started = performance.now();
    const model = options.model ?? config.model;
    const streaming = options.onDelta !== undefined;
    const response = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: options.signal,
      body: JSON.stringify({
        ...(model ? { model } : {}),
        messages: options.messages,
        ...(options.tools?.length
          ? {
              tools: options.tools.map((tool) => ({
                type: "function",
                function: { name: tool.name, description: tool.description, parameters: toolParametersSchema(tool) },
              })),
            }
          : {}),
        ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(streaming ? { stream: true, stream_options: { include_usage: true } } : {}),
        ...options.extra,
      }),
    });
    if (!response.ok) {
      throw new Error(`Chat request failed: ${response.status} ${await response.text().catch(() => "")}`.trim());
    }

    let text = "";
    let reasoning = "";
    let usage: Usage = {};
    const calls: { id: string; name: string; arguments: string }[] = [];

    function absorb(message: ResponseMessage) {
      if (message.content) {
        text += message.content;
        if (streaming) options.onDelta!({ text: message.content });
      }
      if (message.reasoning_content) {
        reasoning += message.reasoning_content;
        if (streaming) options.onDelta!({ reasoning: message.reasoning_content });
      }
      for (const [position, part] of (message.tool_calls ?? []).entries()) {
        // Streamed calls arrive in pieces keyed by index; a whole message lists them in order.
        const index = part.index ?? position;
        const call = (calls[index] ??= { id: "", name: "", arguments: "" });
        if (part.id) call.id = part.id;
        if (part.function?.name) call.name += part.function.name;
        if (part.function?.arguments) call.arguments += part.function.arguments;
      }
    }

    if (streaming) {
      for await (const data of serverSentEvents(response)) {
        if (data === "[DONE]") break;
        const chunk = JSON.parse(data) as { choices?: { delta?: ResponseMessage }[]; usage?: Usage };
        if (chunk.usage) usage = chunk.usage;
        const delta = chunk.choices?.[0]?.delta;
        if (delta) absorb(delta);
      }
    } else {
      const data = (await response.json()) as { choices: { message: ResponseMessage }[]; usage?: Usage };
      absorb(data.choices[0]?.message ?? {});
      usage = data.usage ?? {};
    }

    return {
      text: text.trim(),
      reasoning: reasoning.trim(),
      toolCalls: calls.filter(Boolean),
      usage: { inputTokens: usage.prompt_tokens ?? 0, outputTokens: usage.completion_tokens ?? 0 },
      ms: Math.round(performance.now() - started),
    };
  }

  return { complete };
}

export type ChatClient = ReturnType<typeof createChatClient>;

/** The `data:` payloads of a text/event-stream response. */
async function* serverSentEvents(response: Response): AsyncGenerator<string> {
  if (!response.body) return;
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = event
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) yield data;
    }
  }
}
