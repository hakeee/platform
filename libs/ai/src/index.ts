/**
 * AI for apps, independent of the model behind it. A `Provider` talks to one
 * model (Ollama, any OpenAI-compatible server or cloud API, or a fake for
 * tests). An `Assistant` puts the rules around it that every app needs:
 *
 * - Local first: cloud providers are used only when the caller's consent
 *   says so (`allowCloud`), never as a silent fallback.
 * - Prompts are built from named facts the task allows, plus the user's own
 *   material, with contact details redacted.
 * - Every call has a timeout, so a slow model never blocks the request that
 *   asked for it, and reports a usage event with sizes and timings, never text.
 * - Output is a draft: what to do with it is the app's decision.
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface GenerateRequest {
  messages: readonly ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  /** A JSON Schema the output must follow (providers that support structured output). */
  jsonSchema?: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface GenerateResult {
  text: string;
  provider: string;
  model: string;
  promptTokens?: number;
  completionTokens?: number;
}

export interface Provider {
  /** A name for logs and settings, e.g. `ollama` or `openai`. */
  readonly id: string;
  /** Cloud providers send text off the machine and need consent. */
  readonly kind: "local" | "cloud";
  readonly model: string;
  generate(request: GenerateRequest): Promise<GenerateResult>;
  /** Text as it's generated, chunk by chunk. */
  stream?(request: GenerateRequest): AsyncIterable<string>;
  /** The same provider aimed at another model (a per-org model choice), when it can retarget. */
  withModel?(model: string): Provider;
}

type Fetch = typeof fetch;

async function* lines(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) yield line;
    }
  }
  if (buffer.trim()) yield buffer.trim();
}

async function failure(response: Response, what: string): Promise<Error> {
  const detail = (await response.text().catch(() => "")).slice(0, 200);
  return new Error(`${what} failed: ${response.status}${detail ? ` ${detail}` : ""}`);
}

/**
 * Ollama's chat API (`/api/chat`), local by default. `think` turns a
 * reasoning model's thinking on or off (Qwen 3, DeepSeek R1…); off makes
 * drafts much faster. Leave it out for models without thinking.
 */
export function ollamaProvider(options: { baseUrl: string; model: string; kind?: "local" | "cloud"; think?: boolean; fetch?: Fetch }): Provider {
  const f = options.fetch ?? fetch;
  const body = (r: GenerateRequest, stream: boolean) =>
    JSON.stringify({
      model: options.model,
      messages: r.messages,
      stream,
      format: r.jsonSchema,
      ...(options.think === undefined ? {} : { think: options.think }),
      options: { temperature: r.temperature ?? 0.3, ...(r.maxTokens ? { num_predict: r.maxTokens } : {}) },
    });
  return {
    id: "ollama",
    kind: options.kind ?? "local",
    model: options.model,
    withModel: (model) => ollamaProvider({ ...options, model: model.replace(/^ollama\//, "") }),
    async generate(r) {
      const res = await f(`${options.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body(r, false),
        signal: r.signal,
      });
      if (!res.ok) throw await failure(res, "Ollama request");
      const data = (await res.json()) as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number };
      return {
        text: data.message?.content ?? "",
        provider: "ollama",
        model: options.model,
        promptTokens: data.prompt_eval_count,
        completionTokens: data.eval_count,
      };
    },
    async *stream(r) {
      const res = await f(`${options.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body(r, true),
        signal: r.signal,
      });
      if (!res.ok || !res.body) throw await failure(res, "Ollama request");
      for await (const line of lines(res.body)) {
        const data = JSON.parse(line) as { message?: { content?: string }; done?: boolean };
        if (data.message?.content) yield data.message.content;
        if (data.done) return;
      }
    },
  };
}

/**
 * Any server speaking the OpenAI chat completions API (`/v1/chat/completions`):
 * llama.cpp's server, vLLM, LM Studio locally, or a cloud API. `kind` says
 * which; a cloud provider needs consent before the assistant uses it.
 */
export function openAiCompatibleProvider(options: {
  id?: string;
  baseUrl: string;
  /** Omit for "auto": the server picks (e.g. the AI router's defaults). */
  model?: string;
  apiKey?: string;
  kind: "local" | "cloud";
  fetch?: Fetch;
}): Provider {
  const f = options.fetch ?? fetch;
  const id = options.id ?? "openai-compatible";
  const headers = { "content-type": "application/json", ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}) };
  const body = (r: GenerateRequest, stream: boolean) =>
    JSON.stringify({
      ...(options.model ? { model: options.model } : {}),
      messages: r.messages,
      stream,
      temperature: r.temperature ?? 0.3,
      ...(r.maxTokens ? { max_tokens: r.maxTokens } : {}),
      ...(r.jsonSchema ? { response_format: { type: "json_schema", json_schema: { name: "output", schema: r.jsonSchema, strict: true } } } : {}),
    });
  return {
    id,
    kind: options.kind,
    model: options.model ?? "auto",
    withModel: (model) => openAiCompatibleProvider({ ...options, model }),
    async generate(r) {
      const res = await f(`${options.baseUrl}/v1/chat/completions`, { method: "POST", headers, body: body(r, false), signal: r.signal });
      if (!res.ok) throw await failure(res, `${id} request`);
      const data = (await res.json()) as {
        model?: string;
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      return {
        text: data.choices?.[0]?.message?.content ?? "",
        provider: id,
        model: data.model ?? options.model ?? "auto",
        promptTokens: data.usage?.prompt_tokens,
        completionTokens: data.usage?.completion_tokens,
      };
    },
    async *stream(r) {
      const res = await f(`${options.baseUrl}/v1/chat/completions`, { method: "POST", headers, body: body(r, true), signal: r.signal });
      if (!res.ok || !res.body) throw await failure(res, `${id} request`);
      for await (const line of lines(res.body)) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") return;
        const text = (JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] }).choices?.[0]?.delta?.content;
        if (text) yield text;
      }
    },
  };
}

/**
 * A provider that takes `concurrent` requests at a time (default 1); the others wait their turn, in order, up to
 * `maxQueue` (default 8), and beyond that are refused as busy. For a local model with one slot (colibri,
 * llama.cpp with one KV slot): requests wait here rather than time out in the server's queue. A waiting request
 * whose signal aborts (a timeout, a closed page) leaves the queue; a stream holds its turn until it's read or dropped.
 */
export function limitProvider(
  provider: Provider,
  options: { concurrent?: number; maxQueue?: number } = {},
): Provider & { readonly waiting: number; readonly active: number } {
  const concurrent = Math.max(1, options.concurrent ?? 1);
  const maxQueue = options.maxQueue ?? 8;
  let active = 0;
  const queue: { go: () => void; fail: (reason: unknown) => void }[] = [];
  const acquire = (signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      if (active < concurrent) {
        active++;
        return resolve();
      }
      if (queue.length >= maxQueue) return reject(new AiUnavailableError("the AI is busy with other requests; try again in a moment"));
      const entry = {
        go: () => {
          signal?.removeEventListener("abort", leave);
          active++;
          resolve();
        },
        fail: reject,
      };
      const leave = () => {
        const i = queue.indexOf(entry);
        if (i >= 0) queue.splice(i, 1);
        reject(signal!.reason);
      };
      signal?.addEventListener("abort", leave, { once: true });
      queue.push(entry);
    });
  const release = () => {
    active--;
    queue.shift()?.go();
  };
  const limited: Provider & { readonly waiting: number; readonly active: number } = {
    id: provider.id,
    kind: provider.kind,
    model: provider.model,
    ...(provider.withModel ? { withModel: (model: string) => limitProvider(provider.withModel!(model), options) } : {}),
    get waiting() {
      return queue.length;
    },
    get active() {
      return active;
    },
    async generate(request) {
      await acquire(request.signal);
      try {
        return await provider.generate(request);
      } finally {
        release();
      }
    },
    ...(provider.stream
      ? {
          async *stream(request: GenerateRequest) {
            await acquire(request.signal);
            try {
              yield* provider.stream!(request);
            } finally {
              release();
            }
          },
        }
      : {}),
  };
  return limited;
}

// --- Speech to text -----------------------------------------------------------

/** Turns speech into text: a local model (`llama serve` with LFM3-Omni, a Whisper server) or a cloud one. */
export interface Transcriber {
  readonly id: string;
  /** Cloud transcribers send the voice off the machine and need consent. */
  readonly kind: "local" | "cloud";
  readonly model: string;
  /** One utterance: raw PCM, 16-bit little-endian, mono, at `sampleRate`. */
  transcribe(audio: { pcm16: Uint8Array; sampleRate: number }, options?: { language?: string; prompt?: string; signal?: AbortSignal }): Promise<string>;
  /** The same transcriber aimed at another model (a per-org model choice), when it can retarget. */
  withModel?(model: string): Transcriber;
}

/** A WAV file of 16-bit mono PCM (a 44-byte header in front), what transcription endpoints take. */
export function wavOf(pcm16: Uint8Array, sampleRate: number): Uint8Array {
  const out = new Uint8Array(44 + pcm16.length);
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + pcm16.length, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, pcm16.length, true);
  out.set(pcm16, 44);
  return out;
}

/**
 * A server with the OpenAI `POST /v1/audio/transcriptions`: `llama serve` (`model: "omni"` in router mode),
 * a Whisper server, or OpenAI itself (`kind: "cloud"`).
 */
export function openAiCompatibleTranscriber(options: {
  id?: string;
  baseUrl: string;
  /** Omit for "auto": the server picks (e.g. the AI router's audio default). */
  model?: string;
  apiKey?: string;
  kind: "local" | "cloud";
  fetch?: Fetch;
}): Transcriber {
  const f = options.fetch ?? fetch;
  const id = options.id ?? "openai-compatible";
  return {
    id,
    kind: options.kind,
    model: options.model ?? "auto",
    withModel: (model) => openAiCompatibleTranscriber({ ...options, model }),
    async transcribe(audio, call = {}) {
      const form = new FormData();
      form.append("file", new Blob([wavOf(audio.pcm16, audio.sampleRate) as BlobPart], { type: "audio/wav" }), "speech.wav");
      if (options.model) form.append("model", options.model);
      if (call.language) form.append("language", call.language);
      if (call.prompt) form.append("prompt", call.prompt);
      const res = await f(`${options.baseUrl.replace(/\/+$/, "")}/v1/audio/transcriptions`, {
        method: "POST",
        body: form,
        ...(options.apiKey ? { headers: { authorization: `Bearer ${options.apiKey}` } } : {}),
        ...(call.signal ? { signal: call.signal } : {}),
      });
      if (!res.ok) throw await failure(res, `${id} transcription`);
      return (((await res.json()) as { text?: string }).text ?? "").trim();
    },
  };
}

/** A transcriber that answers with a function: for tests and development without a speech model. */
export function fakeTranscriber(
  answer: (audio: { pcm16: Uint8Array; sampleRate: number }, language?: string) => string,
  options: { kind?: "local" | "cloud" } = {},
): Transcriber {
  return { id: "fake", kind: options.kind ?? "local", model: "fake", transcribe: async (audio, call) => answer(audio, call?.language) };
}

/** A provider that answers with a function: for tests, demos without a model, and offline development. */
export function fakeProvider(
  answer: (request: GenerateRequest) => string | Promise<string>,
  options: { kind?: "local" | "cloud"; delayMs?: number } = {},
): Provider {
  const wait = (signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (!options.delayMs) return resolve();
      const t = setTimeout(resolve, options.delayMs);
      signal?.addEventListener("abort", () => {
        clearTimeout(t);
        reject(signal.reason ?? new Error("aborted"));
      });
    });
  return {
    id: "fake",
    kind: options.kind ?? "local",
    model: "fake",
    async generate(r) {
      await wait(r.signal);
      return { text: await answer(r), provider: "fake", model: "fake" };
    },
    async *stream(r) {
      await wait(r.signal);
      for (const word of (await answer(r)).split(/(?<=\s)/)) yield word;
    },
  };
}

// --- Embeddings ----------------------------------------------------------------

/**
 * Turns texts into vectors for search by meaning (a question finds a page
 * that says it in other words, or in another language). Vectors from
 * different models don't compare, so stores key them by `model`. A cloud
 * embedder sends the text off the machine: prefer a local model.
 */
export interface Embedder {
  readonly id: string;
  readonly kind: "local" | "cloud";
  readonly model: string;
  /** One vector per text, in order. */
  embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]>;
}

/** Ollama's embeddings (`/api/embed`), e.g. `nomic-embed-text` or `bge-m3` (many languages). */
export function ollamaEmbedder(options: { baseUrl: string; model: string; kind?: "local" | "cloud"; fetch?: Fetch }): Embedder {
  const f = options.fetch ?? fetch;
  return {
    id: "ollama",
    kind: options.kind ?? "local",
    model: options.model,
    async embed(texts, signal) {
      if (!texts.length) return [];
      const res = await f(`${options.baseUrl}/api/embed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: options.model, input: texts }),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) throw await failure(res, "Ollama embedding");
      const data = (await res.json()) as { embeddings?: number[][] };
      if (data.embeddings?.length !== texts.length) throw new Error("Ollama embedding: wrong number of vectors");
      return data.embeddings;
    },
  };
}

/** Any server speaking the OpenAI embeddings API (`/v1/embeddings`): llama.cpp, vLLM, LM Studio, or a cloud API. */
export function openAiCompatibleEmbedder(options: {
  id?: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  kind: "local" | "cloud";
  fetch?: Fetch;
}): Embedder {
  const f = options.fetch ?? fetch;
  const id = options.id ?? "openai-compatible";
  return {
    id,
    kind: options.kind,
    model: options.model,
    async embed(texts, signal) {
      if (!texts.length) return [];
      const res = await f(`${options.baseUrl}/v1/embeddings`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}) },
        body: JSON.stringify({ model: options.model, input: texts }),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) throw await failure(res, `${id} embedding`);
      const data = (await res.json()) as { data?: { index: number; embedding: number[] }[] };
      const out = [...(data.data ?? [])].sort((a, b) => a.index - b.index).map((d) => d.embedding);
      if (out.length !== texts.length) throw new Error(`${id} embedding: wrong number of vectors`);
      return out;
    },
  };
}

/**
 * Vectors without a model, for tests and demos: each word (accents and case
 * folded, cut to five letters) lands in a slot by its hash, so texts sharing
 * words point the same way. `synonyms` are groups of words that count as the
 * same word ("recall", "přivolání"), standing in for what a real model knows.
 */
export function fakeEmbedder(options: { dimensions?: number; synonyms?: readonly (readonly string[])[] } = {}): Embedder {
  const size = options.dimensions ?? 256;
  const fold = (w: string) =>
    w
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .slice(0, 5);
  const same = new Map<string, string>();
  for (const group of options.synonyms ?? []) for (const w of group) same.set(fold(w), fold(group[0]!));
  const slot = (w: string) => {
    let h = 2166136261;
    for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
    return (h >>> 0) % size;
  };
  return {
    id: "fake",
    kind: "local",
    model: `fake-${size}`,
    async embed(texts) {
      return texts.map((text) => {
        const v = new Array<number>(size).fill(0);
        for (const word of text.match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
          const w = fold(word);
          v[slot(same.get(w) ?? w)]! += 1;
        }
        const norm = Math.hypot(...v) || 1;
        return v.map((x) => x / norm);
      });
    },
  };
}

// --- Prompts -------------------------------------------------------------------

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const PHONE = /(?<!\w)\+?\d[\d\s().-]{7,}\d(?!\w)/g;
/** 2026-09-29, 29.9.2026, 29. 9. 2026: digits a phone number never has. */
const DATE = /\d{4}-\d{2}-\d{2}|\d{1,2}\.\s?\d{1,2}\.\s?\d{4}/;
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g;

/** Removes email addresses, phone numbers and IBANs: a model never needs them to write a note. */
export const redactContacts = (text: string) =>
  text
    .replace(EMAIL, "[email]")
    .replace(IBAN, "[account]")
    // A phone number has at least 9 digits; dates (8), and dates followed by a time or another date, stay.
    .replace(PHONE, (m) => (m.replace(/\D/g, "").length >= 9 && !DATE.test(m) ? "[phone]" : m));

export interface Task {
  readonly id: string;
  /** Instructions per language (the output's language), or one text for all. */
  readonly system: string | Readonly<Record<string, string>>;
  /** The facts this task may see; anything else passed in is dropped. */
  readonly facts?: readonly string[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  /** Output longer than this is cut (characters). */
  readonly maxChars?: number;
}

export interface DraftInput {
  /** The language to write in, e.g. `cs`. */
  language: string;
  /** Named facts, e.g. `{ lesson: "Agility, 60 min", dog: "Rex" }`; filtered by the task's `facts`. */
  facts?: Readonly<Record<string, string | number | null | undefined>>;
  /** The user's own material: bullets, earlier private notes, chosen topics. */
  material?: readonly string[];
  /** One-off guidance from the user ("shorter", "more encouraging"). */
  instruction?: string;
  /** Passages from the team's knowledge base (its own pages, picked by search), numbered [1], [2]… in the prompt. */
  knowledge?: readonly { title: string; heading?: string | null; text: string }[];
  /** The records the draft is about (a client, their dog, past lessons), as background. */
  context?: readonly ContextItem[];
}

const LANGUAGE_NAMES: Readonly<Record<string, string>> = { cs: "Czech", en: "English", sk: "Slovak", sv: "Swedish", de: "German", pl: "Polish" };

export function buildMessages(task: Task, input: DraftInput): ChatMessage[] {
  const system = typeof task.system === "string" ? task.system : (task.system[input.language] ?? task.system.en ?? Object.values(task.system)[0] ?? "");
  const allowed = task.facts ? new Set(task.facts) : null;
  const facts = Object.entries(input.facts ?? {}).filter(([k, v]) => v !== null && v !== undefined && String(v).trim() && (!allowed || allowed.has(k)));
  const context = contextText(input.context);
  const parts = [
    facts.length ? `Facts:\n${facts.map(([k, v]) => `- ${k}: ${redactContacts(String(v))}`).join("\n")}` : "",
    context.length ? `What this is about (from the app's records):\n\n${context.join("\n\n")}` : "",
    input.material?.length ? `Material from the user:\n${input.material.map((m) => `- ${redactContacts(m)}`).join("\n")}` : "",
    input.knowledge?.length
      ? `From the team's knowledge base (use what fits; don't invent beyond it):\n${input.knowledge
          .map((k, i) => `[${i + 1}] ${k.title}${k.heading ? ` — ${k.heading}` : ""}\n${redactContacts(k.text)}`)
          .join("\n\n")}`
      : "",
    input.instruction ? `Request: ${redactContacts(input.instruction)}` : "",
    `Write in ${LANGUAGE_NAMES[input.language] ?? input.language}.`,
  ].filter(Boolean);
  return [
    { role: "system", content: system },
    { role: "user", content: parts.join("\n\n") },
  ];
}

/** Records a conversation is about (a client, their dog, past lessons): what the person attached. */
export interface ContextItem {
  title: string;
  facts?: Readonly<Record<string, string | number | null | undefined>>;
  text?: string;
}

export interface ChatInput {
  /** The language to answer in. */
  language: string;
  /** The conversation so far, ending with the person's message: a question, then refinements ("shorter"). */
  messages: readonly { role: "user" | "assistant"; content: string }[];
  /** Attached records, given to the model as background. */
  context?: readonly ContextItem[];
  /** Passages from the knowledge base, numbered [1], [2]… */
  knowledge?: DraftInput["knowledge"];
}

/**
 * A conversation's messages: the task's instructions with the attached
 * records and knowledge passages as background in the system message, then
 * the turns. Contact details are redacted everywhere but the model's own turns.
 */
/** Records as background: a heading, their facts, their text; contact details redacted. */
function contextText(items: readonly ContextItem[] | undefined): string[] {
  return (items ?? []).map((c) => {
    const facts = Object.entries(c.facts ?? {}).filter(([, v]) => v !== null && v !== undefined && String(v).trim());
    return [`## ${redactContacts(c.title)}`, ...facts.map(([k, v]) => `- ${k}: ${redactContacts(String(v))}`), c.text ? redactContacts(c.text) : ""]
      .filter(Boolean)
      .join("\n");
  });
}

export function buildChatMessages(task: Task, input: ChatInput): ChatMessage[] {
  const system = typeof task.system === "string" ? task.system : (task.system[input.language] ?? task.system.en ?? Object.values(task.system)[0] ?? "");
  const context = contextText(input.context);
  const parts = [
    system,
    context.length ? `What this is about (from the app's records):\n\n${context.join("\n\n")}` : "",
    input.knowledge?.length
      ? `From the team's knowledge base:\n${input.knowledge.map((k, i) => `[${i + 1}] ${k.title}${k.heading ? ` — ${k.heading}` : ""}\n${redactContacts(k.text)}`).join("\n\n")}`
      : "",
    `Write in ${LANGUAGE_NAMES[input.language] ?? input.language}.`,
  ].filter(Boolean);
  return [
    { role: "system", content: parts.join("\n\n") },
    ...input.messages.map((m) => ({ role: m.role, content: m.role === "user" ? redactContacts(m.content) : m.content })),
  ];
}

// --- The assistant -------------------------------------------------------------

export interface UsageEvent {
  task: string;
  provider: string;
  model: string;
  kind: "local" | "cloud";
  ms: number;
  inputChars: number;
  outputChars: number;
  ok: boolean;
  error?: string;
  /** Whatever the app passed in `context` (org, user): ids only. */
  context?: Readonly<Record<string, string | number>>;
}

export class AiUnavailableError extends Error {
  constructor(message = "no AI provider is available for this request") {
    super(message);
    this.name = "AiUnavailableError";
  }
}

export class AiTimeoutError extends Error {
  constructor(ms: number) {
    super(`the AI didn't answer within ${Math.round(ms / 1000)} s`);
    this.name = "AiTimeoutError";
  }
}

export interface AssistantOptions {
  /** In order of preference. Cloud providers are skipped unless the call allows them. */
  providers: readonly Provider[];
  timeoutMs?: number;
  onUsage?: (event: UsageEvent) => void;
}

export interface CallOptions {
  /** The caller has consent to send this text to a cloud provider. */
  allowCloud?: boolean;
  /**
   * An explicit model choice for this call (e.g. an org's picker setting).
   * Providers that can retarget (`withModel`) are cloned onto it; others
   * ignore it and keep their configured model.
   */
  model?: string;
  /** Ids for the usage event (org, user, record). Never text. */
  context?: Readonly<Record<string, string | number>>;
  signal?: AbortSignal;
}

export interface Draft {
  text: string;
  provider: string;
  model: string;
  kind: "local" | "cloud";
  ms: number;
  /** Always true: the app decides what to do with it. */
  draft: true;
}

export function createAssistant(options: AssistantOptions) {
  const timeoutMs = options.timeoutMs ?? 60_000;

  const clones = new Map<string, Provider>();
  const pick = (allowCloud: boolean, model?: string) => {
    const i = options.providers.findIndex((x) => x.kind === "local" || allowCloud);
    if (i < 0) throw new AiUnavailableError(options.providers.length ? "only cloud AI is configured, and this request has no consent to use it" : undefined);
    const p = options.providers[i]!;
    if (!model || !p.withModel || p.model === model) return p;
    const key = `${i}:${model}`;
    let clone = clones.get(key);
    if (!clone) {
      clone = p.withModel(model);
      clones.set(key, clone);
    }
    return clone;
  };

  const withTimeout = (signal?: AbortSignal) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new AiTimeoutError(timeoutMs)), timeoutMs);
    signal?.addEventListener("abort", () => controller.abort(signal.reason));
    return { signal: controller.signal, done: () => clearTimeout(timer) };
  };

  const report = (task: Task, p: Provider, started: number, messages: readonly ChatMessage[], output: string, call: CallOptions, error?: unknown) =>
    options.onUsage?.({
      task: task.id,
      provider: p.id,
      model: p.model,
      kind: p.kind,
      ms: Date.now() - started,
      inputChars: messages.reduce((n, m) => n + m.content.length, 0),
      outputChars: output.length,
      ok: !error,
      ...(error ? { error: error instanceof Error ? error.name : "Error" } : {}),
      ...(call.context ? { context: call.context } : {}),
    });

  const finish = (task: Task, text: string) => {
    const t = text.trim();
    return task.maxChars && t.length > task.maxChars ? t.slice(0, task.maxChars).trimEnd() : t;
  };

  return {
    /** Which provider a call would use, or null (for showing "AI unavailable" up front). */
    providerFor(call: Pick<CallOptions, "allowCloud" | "model"> = {}): Pick<Provider, "id" | "kind" | "model"> | null {
      try {
        const p = pick(!!call.allowCloud, call.model);
        return { id: p.id, kind: p.kind, model: p.model };
      } catch {
        return null;
      }
    },

    async draft(task: Task, input: DraftInput, call: CallOptions = {}): Promise<Draft> {
      return generate(task, buildMessages(task, input), call);
    },

    /** The next answer in a conversation (a question, then refinements), with context and knowledge as background. */
    async chat(task: Task, input: ChatInput, call: CallOptions = {}): Promise<Draft> {
      return generate(task, buildChatMessages(task, input), call);
    },

    /** The next answer in a conversation as it's written (see `chat`). */
    async *streamChat(task: Task, input: ChatInput, call: CallOptions = {}): AsyncIterable<string> {
      yield* streamed(task, buildChatMessages(task, input), call);
    },

    /** The draft as it's written. Falls back to one chunk for providers without streaming. */
    async *stream(task: Task, input: DraftInput, call: CallOptions = {}): AsyncIterable<string> {
      yield* streamed(task, buildMessages(task, input), call);
    },

    /** Output that must match a JSON Schema; `parse` validates it (e.g. a zod schema's `parse`). One retry on invalid output. */
    async structured<T>(
      task: Task,
      input: DraftInput,
      schema: { jsonSchema: Record<string, unknown>; parse: (value: unknown) => T },
      call: CallOptions = {},
    ): Promise<T> {
      const p = pick(!!call.allowCloud, call.model);
      const messages = buildMessages(task, input);
      const started = Date.now();
      let lastError: unknown;
      for (let attempt = 0; attempt < 2; attempt++) {
        const t = withTimeout(call.signal);
        try {
          const result = await p.generate({
            messages,
            temperature: task.temperature ?? 0.1,
            maxTokens: task.maxTokens,
            jsonSchema: schema.jsonSchema,
            signal: t.signal,
          });
          const value = schema.parse(JSON.parse(result.text));
          report(task, p, started, messages, result.text, call);
          return value;
        } catch (error) {
          lastError = t.signal.aborted && t.signal.reason instanceof AiTimeoutError ? t.signal.reason : error;
          if (lastError instanceof AiTimeoutError) break;
        } finally {
          t.done();
        }
      }
      report(task, p, started, messages, "", call, lastError);
      throw lastError;
    },
  };

  async function generate(task: Task, messages: ChatMessage[], call: CallOptions): Promise<Draft> {
    const p = pick(!!call.allowCloud, call.model);
    const started = Date.now();
    const t = withTimeout(call.signal);
    try {
      const result = await p.generate({ messages, temperature: task.temperature, maxTokens: task.maxTokens, signal: t.signal });
      const text = finish(task, result.text);
      report(task, p, started, messages, text, call);
      return { text, provider: p.id, model: p.model, kind: p.kind, ms: Date.now() - started, draft: true };
    } catch (error) {
      const reason = t.signal.aborted && t.signal.reason instanceof AiTimeoutError ? t.signal.reason : error;
      report(task, p, started, messages, "", call, reason);
      throw reason;
    } finally {
      t.done();
    }
  }

  async function* streamed(task: Task, messages: ChatMessage[], call: CallOptions): AsyncIterable<string> {
    const p = pick(!!call.allowCloud, call.model);
    const started = Date.now();
    const t = withTimeout(call.signal);
    let out = "";
    try {
      const source = p.stream
        ? p.stream({ messages, temperature: task.temperature, maxTokens: task.maxTokens, signal: t.signal })
        : (async function* () {
            yield (await p.generate({ messages, temperature: task.temperature, maxTokens: task.maxTokens, signal: t.signal })).text;
          })();
      for await (const chunk of source) {
        const room = task.maxChars ? task.maxChars - out.length : Infinity;
        if (room <= 0) break;
        const piece = chunk.slice(0, room);
        out += piece;
        yield piece;
      }
      report(task, p, started, messages, out, call);
    } catch (error) {
      const reason = t.signal.aborted && t.signal.reason instanceof AiTimeoutError ? t.signal.reason : error;
      report(task, p, started, messages, out, call, reason);
      throw reason;
    } finally {
      t.done();
    }
  }
}

export type Assistant = ReturnType<typeof createAssistant>;

export { aiAttr, genAi, traceProvider } from "./telemetry.js";
