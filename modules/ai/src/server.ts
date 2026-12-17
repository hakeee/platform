import { AiTimeoutError, AiUnavailableError, createAssistant, traceProvider, type Provider, type Task, type Transcriber, type UsageEvent } from "@hakeee/ai";
import { OperationError, type AnyContract } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, json, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { defineAutomation, type Label } from "@hakeee/module-kit/automation";
import { and, asc, desc, eq, gte, isNull, like, lt, or } from "drizzle-orm";
import { Readable } from "node:stream";
import { MicdropServer, STT } from "@micdrop/server";
import { fileURLToPath } from "node:url";
import type { ContextInput, ContextItem, KnowledgeInput, Passage } from "@hakeee/module-kit/knowledge";
import type { LookupInput, LookupItem } from "@hakeee/module-kit/records";
import {
  aiContract,
  BROWSER_SPEECH_MODEL,
  chatInput,
  draftInput,
  type ChatReply,
  type Consent,
  type ContextRef,
  type Prompt,
  type Source,
} from "./contract.js";
import { toOtlpTraces, type SpanAttributes, type TelemetrySpan } from "./telemetry.js";
import * as schema from "./schema.js";

const { aiConversation, aiPrompt, aiSetting, aiUsage } = schema;

export interface AiOptions extends ModuleOptions {
  /** In order of preference; cloud ones are used only in orgs that allowed them. */
  providers: readonly Provider[];
  tasks: Readonly<Record<string, Task & { label: string }>>;
  timeoutMs?: number;
  /**
   * Knowledge sources: contracts with a `knowledge` query (`snippetsContract`).
   * Drafts may draw on them and `ask` answers from them, always as the caller.
   */
  knowledge?: readonly AnyContract[];
  /** Overrides for the built-in task that answers questions (its instructions, length). */
  answerTask?: Partial<Task>;
  /**
   * When the knowledge base has nothing on a question: `general` (default)
   * answers from the model's general knowledge, marked as such; `none` says
   * there's nothing and asks no model.
   */
  answerFallback?: "general" | "none";
  /** Overrides for the built-in task that answers without the knowledge base. */
  generalTask?: Partial<Task>;
  /**
   * Context sources: contracts with a `context` query (the app's clients,
   * notes). A conversation about `client:4` gets what each of them says about
   * it, read as the caller.
   */
  context?: readonly AnyContract[];
  /**
   * More record sources to find records in when someone attaches one,
   * beside the context sources (`@hakeee/module-kit/records`). Sources with
   * a `lookup` query are searched through it; the others through their
   * `context` query.
   */
  lookup?: readonly AnyContract[];
  /** Overrides for the built-in assistant prompt conversations start with. */
  assistantTask?: Partial<Task> & { name?: Readonly<Record<string, string>>; description?: Readonly<Record<string, string>> };
  /** How long a kept conversation stays after its last turn, in days. Default 180. */
  keepConversationsDays?: number;
  /** Privacy: which record type is the client subject; conversations about one go when it's erased. Default `client`. */
  clientTarget?: string;
  /**
   * Speaking instead of typing (`DictateButton`): a WebSocket at `<module>/dictate` speaking the Micdrop protocol
   * (the browser finds the turns; each turn's PCM goes to `transcriber`, its text back). Nothing is stored: no
   * audio, no text. `origins`: the pages allowed to open it (browsers send cookies with WebSocket handshakes).
   * Needs `@fastify/websocket` registered by the app. Switched off per org as the use "dictation".
   */
  speech?: { transcriber: Transcriber; origins?: readonly string[] };
  /**
   * Where the settings picker's model list comes from: an OpenAI-compatible
   * server's `/v1/models` (the AI router in Repo Atlas — its ids are
   * "provider/model" and it auto-picks per task when the choice is auto).
   * Without it, the picker offers the configured providers/transcriber.
   */
  modelSourceUrl?: string;
  /**
   * People's say over AI using their details: refs of these `types` (`client`, `pet`) are asked about with `of`,
   * as the caller, which answers each ref's subject's choice: true (agreed), false (refused) or null (not asked).
   * The org's settings say how a null counts (`subjects`). Without it, nobody is asked.
   */
  consent?: {
    types: readonly string[];
    of: (call: Caller, refs: readonly string[]) => Readonly<Record<string, boolean | null>> | Promise<Readonly<Record<string, boolean | null>>>;
  };
}

/**
 * Answers from the passages first, citing them; what they don't cover comes
 * last, after "In general:", without citations, so the person can tell the
 * team's own pages from the model's general knowledge.
 */
export const ANSWER_TASK: Task = {
  id: "knowledge-answer",
  system: {
    en: "You answer a team's questions. Use the numbered passages from their own knowledge base first and cite them like [1]; never cite a passage for something it doesn't say. If the passages don't fully answer the question, add what you know generally in a last, separate paragraph that starts with \"In general:\" and has no citations. Be concise; lists are fine.",
    cs: "Odpovídáš týmu na otázky. Nejdřív použij očíslované úryvky z jeho vlastní znalostní báze a odkazuj na ně jako [1]; nikdy necituj úryvek pro něco, co v něm není. Když úryvky otázku úplně nepokrývají, doplň obecné znalosti v posledním samostatném odstavci, který začíná „Obecně:“ a nemá odkazy. Piš stručně, klidně v bodech.",
  },
  temperature: 0.2,
  maxChars: 4000,
};

/** Answers from general knowledge when the knowledge base has nothing on the question. */
export const GENERAL_TASK: Task = {
  id: "general-answer",
  system: {
    en: "You answer a team's question from general knowledge: their own knowledge base has nothing on it. Be brief and practical. If you're unsure or it depends on their situation, say so.",
    cs: "Odpovídáš týmu na otázku z obecných znalostí: jeho vlastní znalostní báze o ní nic nemá. Piš stručně a prakticky. Když si nejsi jistý nebo to záleží na jejich situaci, řekni to.",
  },
  temperature: 0.3,
  maxChars: 4000,
};

/** The prompt conversations start with: helpful, grounded in the records and passages it's given. */
export const ASSISTANT_TASK: Task = {
  id: "assistant",
  system: {
    en: "You help a team with their work: answering questions, drafting and rewriting texts. Use the records you're given about who or what it's about, and the numbered passages from the team's knowledge base, citing those passages like [1]; never cite a passage for something it doesn't say. The records aren't numbered: never put a [1] after something from them, and with no passages, cite nothing. Say when you don't know or something isn't in the records. When asked to change your last answer, rewrite it and reply with the new version only.",
    cs: "Pomáháš týmu s prací: odpovídáš na otázky, píšeš a přepisuješ texty. Používej záznamy, které dostaneš o tom, koho nebo čeho se to týká, a očíslované úryvky ze znalostní báze týmu a na ty úryvky odkazuj jako [1]; nikdy necituj úryvek pro něco, co v něm není. Záznamy očíslované nejsou: za nic z nich nedávej [1], a bez úryvků neodkazuj vůbec. Řekni, když něco nevíš nebo to v záznamech není. Když tě požádají o úpravu poslední odpovědi, přepiš ji a odpověz jen novou verzí.",
  },
  temperature: 0.4,
  maxChars: 6000,
};
const ASSISTANT_NAME = { en: "Assistant", cs: "Asistent" };
const ASSISTANT_DESCRIPTION = {
  en: "Answers, drafts and rewrites, using the records and pages you attach.",
  cs: "Odpovídá, píše a přepisuje podle připojených záznamů a stránek.",
};
const pick = (texts: Readonly<Record<string, string>>, language: string) => texts[language] ?? texts.en ?? Object.values(texts)[0] ?? "";

const toSource = (p: Passage): Source => ({ ref: p.ref, title: p.title, heading: p.heading, link: p.link ?? null });

/**
 * Micdrop's speech-to-text step on the app's transcriber: each turn's audio (PCM16, 16 kHz, mono) is gathered,
 * transcribed, and its text emitted, one transcript per turn, in the order spoken.
 */
class TranscriberSTT extends STT {
  private queue: Promise<void> = Promise.resolve();
  constructor(
    private readonly transcriber: Transcriber,
    private readonly language: string | undefined,
    private readonly usage: (ms: number, audioBytes: number, text: string, error?: unknown) => void,
  ) {
    super();
  }
  transcribe(audioStream: Readable) {
    const chunks: Buffer[] = [];
    audioStream.on("data", (chunk: Buffer) => chunks.push(chunk));
    const ended = new Promise<void>((resolve) => {
      audioStream.once("end", resolve);
      audioStream.once("close", resolve);
      audioStream.once("error", resolve);
    });
    this.queue = this.queue.then(async () => {
      await ended;
      const pcm = Buffer.concat(chunks);
      const started = Date.now();
      try {
        // A tap on the mic (under 0.2 s) has nothing to say.
        const text =
          pcm.length < 6400 ? "" : await this.transcriber.transcribe({ pcm16: pcm, sampleRate: 16000 }, this.language ? { language: this.language } : {});
        if (pcm.length >= 6400) this.usage(Date.now() - started, pcm.length, text);
        this.emit("Transcript", text);
      } catch (error) {
        this.usage(Date.now() - started, pcm.length, "", error);
        this.emit("Failed", chunks);
      }
    });
  }
}

export function createAiServer(options: AiOptions) {
  const { orgOf, now } = resolveOptions(options);
  const sources = options.knowledge ?? [];
  for (const c of sources)
    if (!("knowledge" in ((c as { queries?: object }).queries ?? {}))) throw new Error(`knowledge source "${c.id}" has no knowledge query`);
  const answerTask = { ...ANSWER_TASK, ...options.answerTask };
  const generalTask = { ...GENERAL_TASK, ...options.generalTask };
  const contextSources = options.context ?? [];
  for (const c of contextSources)
    if (!("context" in ((c as { queries?: object }).queries ?? {}))) throw new Error(`context source "${c.id}" has no context query`);
  const hasLookup = (c: AnyContract) => "lookup" in ((c as { queries?: object }).queries ?? {});
  const lookupSources = [...new Set([...contextSources, ...(options.lookup ?? [])])].filter(hasLookup);
  const {
    name: assistantName = ASSISTANT_NAME,
    description: assistantDescription = ASSISTANT_DESCRIPTION,
    ...assistantOverrides
  } = options.assistantTask ?? {};
  const assistantTask: Task = { ...ASSISTANT_TASK, ...assistantOverrides };
  return defineServerModule({
    contract: aiContract,
    requires: [...new Set([...sources, ...contextSources, ...lookupSources])],
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const record = (e: UsageEvent) =>
        db
          .insert(aiUsage)
          .values({
            orgId: Number(e.context?.org ?? 0),
            userId: e.context?.user === undefined ? null : Number(e.context.user),
            task: e.task,
            provider: e.provider,
            model: e.model,
            kind: e.kind,
            ms: e.ms,
            inputChars: e.inputChars,
            outputChars: e.outputChars,
            ok: e.ok,
            error: e.error ?? null,
            createdAt: now(),
          })
          .run();
      // Every model call becomes a `chat <model>` span (libs/ai telemetry.ts), whichever task asks.
      const assistant = createAssistant({ providers: options.providers.map(traceProvider), timeoutMs: options.timeoutMs, onUsage: record });

      const settingsOf = (orgId: number) => {
        const row = db.select().from(aiSetting).where(eq(aiSetting.orgId, orgId)).get();
        return {
          enabled: row?.enabled ?? true,
          allowCloud: row?.allowCloud ?? false,
          textModel: row?.textModel ?? null,
          speechModel: row?.speechModel ?? null,
          disabledTasks: json<string[]>(row?.disabledTasks, []),
          disabledSources: json<string[]>(row?.disabledSources, []),
          subjects: row?.subjects ?? ("optIn" as const),
          consentBy: row?.consentBy ?? null,
          consentAt: isoOrNull(row?.consentAt),
          consentText: row?.consentText ?? null,
        };
      };
      /** The picker's model list: the router's /v1/models when configured, else the app's own providers. */
      const staticModels = (): { id: string; provider: string; model: string; modalities: string[]; started: boolean | null }[] => [
        ...options.providers.map((p) => ({
          id: `${p.id}/${p.model}`,
          provider: p.id,
          model: p.model,
          modalities: ["chat"],
          started: null,
        })),
        ...(options.speech
          ? [
              {
                id: `${options.speech.transcriber.id}/${options.speech.transcriber.model}`,
                provider: options.speech.transcriber.id,
                model: options.speech.transcriber.model,
                modalities: ["audio"],
                started: null,
              },
            ]
          : []),
      ];
      let modelsCache: { at: number; available: ReturnType<typeof staticModels> } | null = null;
      const availableModels = async () => {
        if (!options.modelSourceUrl) return staticModels();
        if (modelsCache && Date.now() - modelsCache.at < 30_000) return modelsCache.available;
        try {
          const res = await fetch(`${options.modelSourceUrl.replace(/\/+$/, "")}/v1/models`, { signal: AbortSignal.timeout(5000) });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const body = (await res.json()) as { data?: Record<string, unknown>[] };
          if (!Array.isArray(body.data)) throw new Error("no data[]");
          const entryMods = (e: Record<string, unknown>): string[] => {
            const direct = e.modalities ?? e.input_modalities;
            if (Array.isArray(direct) && direct.length) return direct.map(String);
            const arch = e.architecture as Record<string, unknown> | undefined;
            if (Array.isArray(arch?.input_modalities)) {
              return (arch.input_modalities as string[]).map((m) => (m === "text" ? "chat" : m === "image" || m === "video" ? "vision" : m));
            }
            const caps = Array.isArray(e.capabilities) ? e.capabilities.map(String) : [];
            const mods: string[] = [];
            if (caps.includes("completion") || caps.includes("chat") || !caps.length) mods.push("chat");
            if (caps.includes("vision")) mods.push("vision");
            if (caps.includes("audio")) mods.push("audio");
            if (caps.includes("embedding") && !caps.includes("completion")) mods.push("embeddings");
            return mods;
          };
          const available = body.data
            .filter((e) => typeof e.id === "string" && e.id)
            .map((e) => {
              const rawId = String(e.id);
              const slash = rawId.indexOf("/");
              const provider = slash > 0 ? rawId.slice(0, slash) : typeof e.owned_by === "string" && e.owned_by ? e.owned_by : "unknown";
              const status = (e.status as Record<string, unknown> | undefined)?.value;
              return {
                id: slash > 0 ? rawId : `${provider}/${rawId}`,
                provider,
                model: slash > 0 ? rawId.slice(slash + 1) : rawId,
                modalities: entryMods(e),
                started: typeof e.started === "boolean" ? e.started : typeof status === "string" ? status === "loaded" : null,
              };
            });
          modelsCache = { at: Date.now(), available };
          return available;
        } catch {
          return staticModels();
        }
      };
      // Client telemetry (browser spans): kept in memory for the settings diagnostics view,
      // forwarded as OTLP when OTEL_EXPORTER_OTLP_ENDPOINT is set. Attributes are stamped with
      // the caller's ids server-side; the query shows managers everything, others only their own.
      const recentTelemetry: TelemetrySpan[] = [];
      const sanitizeAttrs = (raw: unknown): SpanAttributes => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
        const out: SpanAttributes = {};
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          if (k.length > 80) continue;
          if (typeof v === "string") out[k] = v.slice(0, 300);
          else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
          else if (typeof v === "boolean") out[k] = v;
          if (Object.keys(out).length >= 20) break;
        }
        return out;
      };
      const sanitizeSpan = (raw: unknown): TelemetrySpan | null => {
        if (!raw || typeof raw !== "object") return null;
        const s = raw as Record<string, unknown>;
        if (typeof s.traceId !== "string" || !/^[0-9a-f]{16,64}$/i.test(s.traceId)) return null;
        if (typeof s.spanId !== "string" || !/^[0-9a-f]{8,32}$/i.test(s.spanId)) return null;
        if (typeof s.name !== "string" || !s.name || s.name.length > 80) return null;
        const events = Array.isArray(s.events)
          ? s.events.slice(0, 20).flatMap((e) => {
              const ev = e as Record<string, unknown>;
              return ev && typeof ev.name === "string" && typeof ev.timeUnixMs === "number"
                ? [{ name: String(ev.name).slice(0, 80), timeUnixMs: ev.timeUnixMs, attributes: sanitizeAttrs(ev.attributes) }]
                : [];
            })
          : [];
        return {
          traceId: s.traceId,
          spanId: s.spanId,
          ...(typeof s.parentSpanId === "string" ? { parentSpanId: s.parentSpanId } : {}),
          name: s.name,
          startTimeUnixMs: typeof s.startTimeUnixMs === "number" ? s.startTimeUnixMs : Date.now(),
          endTimeUnixMs: typeof s.endTimeUnixMs === "number" ? s.endTimeUnixMs : null,
          status: s.status === "ok" || s.status === "error" ? s.status : "unset",
          attributes: sanitizeAttrs(s.attributes),
          events,
        };
      };

      const taskOf = (key: string) => {
        const t = options.tasks[key];
        if (!t) throw new OperationError(400, `unknown AI task "${key}"`);
        return t;
      };
      const prepare = (call: Caller, task: string | Task) => {
        const orgId = orgOf(call);
        const s = settingsOf(orgId);
        if (!s.enabled) throw new OperationError(409, "AI is switched off for this organization");
        if (typeof task === "string" && s.disabledTasks.includes(task)) throw new OperationError(409, `this use of AI ("${task}") is switched off here`);
        return {
          t: typeof task === "string" ? taskOf(task) : task,
          orgId,
          allowCloud: s.allowCloud,
          model: s.textModel ?? undefined,
          context: { org: orgId, user: call.userId },
        };
      };
      /** The best passages from every source, as the caller; a failing source is left out. */
      /** The sources this org lets the AI read. */
      const allowed = <C extends AnyContract>(call: Caller, list: readonly C[]) => {
        const off = new Set(settingsOf(orgOf(call)).disabledSources);
        return list.filter((c) => !off.has(c.id));
      };
      const gather = async (call: Caller, input: Omit<KnowledgeInput, "limit">, limit = 6): Promise<Passage[]> => {
        const from = allowed(call, sources);
        if (!from.length) return [];
        const use = ctx.use as unknown as (c: AnyContract) => { queries: { knowledge(call: Caller, input: KnowledgeInput): Promise<Passage[]> } };
        const lists = await Promise.all(
          from.map((c) =>
            use(c)
              .queries.knowledge(call, { ...input, limit })
              .catch(() => [] as Passage[]),
          ),
        );
        return lists
          .flat()
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);
      };
      /** A draft's knowledge: searched for its query, else its instruction and facts; pages picked by hand (`refs`) come whole. */
      const knowledgeFor = (call: Caller, input: typeof draftInput._output) => {
        if (!input.knowledge) return Promise.resolve([]);
        const { query, tags, refs } = input.knowledge;
        const text =
          query?.trim() ||
          (refs?.length ? "" : [input.instruction, ...Object.values(input.facts ?? {})].filter((v) => v !== null && v !== undefined).join(" "));
        return gather(call, { query: text, language: input.language, ...(tags ? { tags } : {}), ...(refs ? { refs } : {}) });
      };
      /** What every context source says about `input`, as the caller; a failing source is left out. */
      const contextOf = async (call: Caller, input: ContextInput, all: readonly AnyContract[] = contextSources): Promise<ContextItem[]> => {
        const from = allowed(call, all);
        if (!from.length) return [];
        const use = ctx.use as unknown as (c: AnyContract) => { queries: { context(call: Caller, input: ContextInput): Promise<ContextItem[]> } };
        const lists = await Promise.all(
          from.map((c) =>
            use(c)
              .queries.context(call, input)
              .catch(() => [] as ContextItem[]),
          ),
        );
        return lists.flat();
      };
      const toContextRef = (item: ContextItem): ContextRef => ({ ref: item.ref, title: item.title, link: item.link ?? null });
      /** One item per record: what other sources say about it (notes about a client) goes under the record's own title. */
      const merged = (items: readonly ContextItem[]): ContextItem[] => {
        const byRef = new Map<string, ContextItem>();
        // The record's own item (the one linking to its page) leads, whatever order the sources answered in.
        const ordered = [...items].sort((a, b) => Number(!a.link) - Number(!b.link));
        for (const item of ordered) {
          const first = byRef.get(item.ref);
          if (!first) byRef.set(item.ref, { ...item, facts: { ...item.facts } });
          else
            byRef.set(item.ref, {
              ...first,
              facts: { ...item.facts, ...first.facts },
              text: [first.text, item.text && `${item.title}:\n${item.text}`].filter(Boolean).join("\n\n"),
            });
        }
        return [...byRef.values()];
      };

      /** Each ref's subject's say, and whether AI may use it under the org's rule; refs nobody is asked about are allowed. */
      const consentOf = async (call: Caller, refs: readonly string[]): Promise<Consent[]> => {
        const types = new Set(options.consent?.types ?? []);
        const asked = [...new Set(refs)].filter((r) => types.has(r.slice(0, r.indexOf(":"))));
        const given = asked.length && options.consent ? await options.consent.of(call, asked) : {};
        const optOut = settingsOf(orgOf(call)).subjects === "optOut";
        return [...new Set(refs)].map((ref) => {
          if (!asked.includes(ref)) return { ref, allowed: true, given: null };
          const g = given[ref] ?? null;
          return { ref, allowed: g === true || (optOut && g === null), given: g };
        });
      };
      /** Splits refs into those AI may use and those withheld (no yes from their subject). */
      const screen = async (call: Caller, refs: readonly string[]) => {
        const c = await consentOf(call, refs);
        return { use: c.filter((x) => x.allowed).map((x) => x.ref), withheld: c.filter((x) => !x.allowed).map((x) => x.ref) };
      };
      /** A draft about records: refused while a subject hasn't agreed; else what the sources say about them. */
      const aboutFor = async (call: Caller, input: typeof draftInput._output) => {
        if (!input.about?.length) return [];
        const { use, withheld } = await screen(call, input.about);
        if (withheld.length) throw new OperationError(403, `no consent to AI for ${withheld.join(", ")}`);
        return merged(await contextOf(call, { refs: use, language: input.language }));
      };

      type PromptRow = typeof aiPrompt.$inferSelect;
      const promptOf = (row: PromptRow, userId: number, manager: boolean): Prompt => ({
        key: `prompt:${row.id}`,
        name: row.name,
        description: row.description,
        system: row.system,
        scope: row.ownerId === null ? "org" : "mine",
        editable: row.ownerId === null ? manager : row.ownerId === userId,
        knowledge: row.knowledge,
        tags: json<string[]>(row.knowledgeTags, []),
      });
      /** A prompt row the caller can see: the org's, or their own. */
      const visiblePrompt = (call: Caller, id: number) =>
        db
          .select()
          .from(aiPrompt)
          .where(and(eq(aiPrompt.id, id), eq(aiPrompt.orgId, orgOf(call)), or(isNull(aiPrompt.ownerId), eq(aiPrompt.ownerId, call.userId))))
          .get();
      /** The task behind a prompt key, and its default knowledge setting. */
      const promptTask = (call: Caller, key = "assistant"): { task: Task; knowledge: boolean; tags: string[] } => {
        if (key === "assistant") return { task: assistantTask, knowledge: sources.length > 0, tags: [] };
        if (key.startsWith("task:")) return { task: taskOf(key.slice(5)), knowledge: false, tags: [] };
        const row = key.startsWith("prompt:") ? visiblePrompt(call, Number(key.slice(7))) : undefined;
        if (!row) throw new OperationError(404, `unknown prompt "${key}"`);
        return {
          task: { id: "custom", system: row.system, temperature: 0.4, maxChars: 6000 },
          knowledge: row.knowledge,
          tags: json<string[]>(row.knowledgeTags, []),
        };
      };

      const asOperationError = (error: unknown) =>
        error instanceof AiUnavailableError
          ? new OperationError(503, error.message)
          : error instanceof AiTimeoutError
            ? new OperationError(504, error.message)
            : error;
      const manager = async (call: Caller) => {
        if (!(await ctx.can(call, "ai:manage"))) throw new OperationError(403, "changing AI settings needs ai:manage");
      };

      /** What one turn of a conversation needs: the prompt's task, the records attached, the knowledge found. */
      async function prepareTurn(call: Caller, { prompt, language, messages, context: refs, knowledge: wanted }: typeof chatInput._output) {
        const { task, knowledge: byDefault, tags: promptTags } = promptTask(call, prompt);
        if (messages.at(-1)?.role !== "user") throw new OperationError(400, "a conversation ends with the person's message");
        const useKnowledge = (wanted?.enabled ?? byDefault) && sources.length > 0;
        const tags = wanted?.tags ?? (promptTags.length ? promptTags : undefined);
        // Searched with everything the person wrote: "shorter, please" alone finds nothing, the question before it does.
        const query = messages
          .filter((m) => m.role === "user")
          .map((m) => m.content)
          .join("\n")
          .slice(-2000);
        const { use: refsUsed, withheld } = refs?.length ? await screen(call, refs) : { use: [] as string[], withheld: [] as string[] };
        const [knowledge, context] = await Promise.all([
          useKnowledge ? gather(call, { query, language, ...(tags ? { tags } : {}), ...(wanted?.refs ? { refs: wanted.refs } : {}) }) : Promise.resolve([]),
          refsUsed.length ? contextOf(call, { refs: refsUsed, language }).then(merged) : Promise.resolve([]),
        ]);
        const { t, allowCloud, model, context: usage } = prepare(call, task);
        return {
          t,
          input: { language, messages, context, knowledge },
          options: { allowCloud, model, context: usage },
          about: {
            sources: knowledge.map(toSource),
            general: useKnowledge && !knowledge.length,
            context: context.map(toContextRef),
            ...(withheld.length ? { withheld } : {}),
          },
        };
      }

      /** Models cite what they were given even when it isn't a numbered passage: a [n] with no passage n goes. */
      const uncited = (text: string, passages: number) => text.replace(/ ?\[(\d+)\]/g, (m, n: string) => (Number(n) >= 1 && Number(n) <= passages ? m : ""));

      /** One turn of a conversation: the prompt, the records attached, the knowledge base. Behind `chat` and rules' "write with AI". */
      async function converse(call: Caller, input: typeof chatInput._output) {
        const turn = await prepareTurn(call, input);
        const conversationId = keptFor(call, input);
        try {
          const d = await assistant.chat(turn.t, turn.input, turn.options);
          const reply = { text: uncited(d.text, turn.input.knowledge.length), provider: d.provider, model: d.model, kind: d.kind, ms: d.ms, ...turn.about };
          if (conversationId !== null) keep(conversationId, input, reply);
          return { ...reply, conversationId };
        } catch (error) {
          if (conversationId !== null && !input.conversationId) dropIfEmpty(conversationId);
          throw asOperationError(error);
        }
      }

      // --- kept conversations: each person's own ---------------------------------------
      const keepMs = (options.keepConversationsDays ?? 180) * 86_400_000;
      const ownConversation = (call: Caller, id: number) => {
        const row = db
          .select()
          .from(aiConversation)
          .where(and(eq(aiConversation.id, id), eq(aiConversation.orgId, orgOf(call)), eq(aiConversation.userId, call.userId)))
          .get();
        if (!row) throw new OperationError(404, "no such conversation");
        return row;
      };
      /** The conversation a turn goes into: the one named, a new one when asked to save, or none. */
      const keptFor = (call: Caller, input: typeof chatInput._output): number | null => {
        if (input.conversationId) return ownConversation(call, input.conversationId).id;
        if (!input.save) return null;
        const at = now();
        // Old conversations go as new ones start.
        db.delete(aiConversation)
          .where(lt(aiConversation.updatedAt, at - keepMs))
          .run();
        const first =
          input.messages
            .find((m) => m.role === "user")
            ?.content.trim()
            .replace(/\s+/g, " ") ?? "";
        return db
          .insert(aiConversation)
          .values({
            orgId: orgOf(call),
            userId: call.userId,
            title: first.length > 80 ? `${first.slice(0, 79)}…` : first,
            prompt: input.prompt ?? "assistant",
            createdAt: at,
            updatedAt: at,
          })
          .returning({ id: aiConversation.id })
          .get().id;
      };
      /** Stores the conversation as it stands after an answer. */
      const keep = (id: number, input: typeof chatInput._output, reply: ChatReply) => {
        const { text, conversationId: _, ...about } = reply;
        const messages = [...input.messages.map((m) => ({ ...m, reply: null })), { role: "assistant" as const, content: text, reply: about }];
        // Earlier answers keep what they drew on.
        const before = json<{ role: string; content: string; reply: unknown }[]>(
          db.select().from(aiConversation).where(eq(aiConversation.id, id)).get()?.messages,
          [],
        );
        for (const [i, m] of messages.entries())
          if (m.role === "assistant" && m.reply === null && before[i]?.content === m.content) m.reply = before[i]!.reply as never;
        db.update(aiConversation)
          .set({ messages: JSON.stringify(messages), context: JSON.stringify(input.context ?? []), prompt: input.prompt ?? "assistant", updatedAt: now() })
          .where(eq(aiConversation.id, id))
          .run();
      };
      const dropIfEmpty = (id: number) =>
        db
          .delete(aiConversation)
          .where(and(eq(aiConversation.id, id), eq(aiConversation.messages, "[]")))
          .run();
      const summary = (r: typeof aiConversation.$inferSelect) => ({
        id: r.id,
        title: r.title,
        prompt: r.prompt,
        turns: json<unknown[]>(r.messages, []).length,
        updatedAt: iso(r.updatedAt),
      });

      const L = (en: string, cs: string): Label => ({ en, cs });
      const automation = defineAutomation<Caller>({
        actions: {
          write: {
            label: L("Write with AI (draft, summary, digest)", "Napsat s AI (koncept, shrnutí, přehled)"),
            params: [
              {
                key: "prompt",
                label: L("Prompt", "Pokyn"),
                kind: "choice",
                choices: (call) => [
                  { value: "assistant", label: { en: pick(assistantName, "en"), ...assistantName } },
                  ...Object.entries(options.tasks).map(([key, t]) => ({ value: `task:${key}`, label: t.label })),
                  ...db
                    .select()
                    .from(aiPrompt)
                    .where(and(eq(aiPrompt.orgId, orgOf(call)), isNull(aiPrompt.ownerId)))
                    .all()
                    .map((row) => ({ value: `prompt:${row.id}`, label: row.name })),
                ],
              },
              {
                key: "instruction",
                label: L("What to write", "Co napsat"),
                kind: "longText",
                required: true,
                help: L(
                  "E.g. “A friendly reminder that {title} is overdue.” Fields from the event fill in.",
                  "Např. „Přátelská připomínka, že {title} je po termínu.“ Pole z události se doplní.",
                ),
              },
              {
                key: "about",
                label: L("About (record)", "O čem (záznam)"),
                kind: "ref",
                help: L("E.g. {ref}: what the records say about it goes along.", "Např. {ref}: přidá se, co o něm říkají záznamy."),
              },
              { key: "knowledge", label: L("Use the knowledge base", "Použít znalostní bázi"), kind: "boolean" },
            ],
            returns: [{ path: "text", label: L("The text", "Text"), kind: "longText" }],
            run: async (call, p, { language }) => {
              const answer = await converse(call, {
                prompt: typeof p.prompt === "string" ? p.prompt : "assistant",
                language,
                messages: [{ role: "user", content: String(p.instruction).slice(0, 8000) }],
                ...(p.about ? { context: [String(p.about)] } : {}),
                ...(p.knowledge === undefined ? {} : { knowledge: { enabled: p.knowledge === true } }),
              });
              return { text: answer.text };
            },
          },
        },
      });

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select({ id: aiUsage.id }).from(aiUsage).where(eq(aiUsage.userId, userId)).all().length;
          const prompts = db.select({ name: aiPrompt.name, system: aiPrompt.system }).from(aiPrompt).where(eq(aiPrompt.ownerId, userId)).all();
          const conversations = db
            .select()
            .from(aiConversation)
            .where(eq(aiConversation.userId, userId))
            .all()
            .map((r) => ({
              title: r.title,
              messages: json<{ role: string; content: string }[]>(r.messages, []).map(({ role, content }) => ({ role, content })),
              updatedAt: iso(r.updatedAt),
            }));
          return n || prompts.length || conversations.length
            ? {
                ...(n ? { aiDrafts: n } : {}),
                ...(prompts.length ? { aiPrompts: prompts } : {}),
                ...(conversations.length ? { aiConversations: conversations } : {}),
              }
            : undefined;
        },
        erase: (_call, userId) => {
          // Someone's own prompts and conversations are theirs: they go with them. The org's prompts they wrote stay, without their name.
          const deleted =
            db.delete(aiPrompt).where(eq(aiPrompt.ownerId, userId)).run().changes +
            db.delete(aiConversation).where(eq(aiConversation.userId, userId)).run().changes;
          const anonymized =
            db.update(aiUsage).set({ userId: null }).where(eq(aiUsage.userId, userId)).run().changes +
            db.update(aiPrompt).set({ createdBy: null }).where(eq(aiPrompt.createdBy, userId)).run().changes;
          return { anonymized, deleted };
        },
      });

      // A conversation with a client attached holds what was said about them: it goes when they're erased.
      const clientTarget = options.clientTarget ?? "client";
      const aboutClient = (id: number) => like(aiConversation.context, `%${JSON.stringify(`${clientTarget}:${id}`)}%`);
      ctx.privacy.handle(clientTarget, {
        export: (_call, id) => {
          const n = db.select({ id: aiConversation.id }).from(aiConversation).where(aboutClient(id)).all().length;
          return n ? { aiConversationsAbout: n } : undefined;
        },
        erase: (_call, id) => ({ removed: db.delete(aiConversation).where(aboutClient(id)).run().changes }),
      });

      // Speaking instead of typing: who may open the socket is decided before it opens, then each turn is transcribed in order.
      const speech = options.speech;
      if (speech) {
        const admitted = new WeakMap<object, { call: Caller; language?: string }>();
        ctx.routes((app) => {
          app.get(
            "/dictate",
            {
              websocket: true,
              preValidation: async (request, reply) => {
                if (speech.origins && !speech.origins.includes(String(request.headers.origin))) return reply.code(403).send({ error: "origin not allowed" });
                const call = ctx.requireCaller(request, reply);
                if (!call) return reply;
                if (!(await ctx.can(call, "ai:draft"))) return reply.code(403).send({ error: "not allowed" });
                const s = settingsOf(orgOf(call));
                if (!s.enabled || s.disabledTasks.includes("dictation")) return reply.code(409).send({ error: "dictation is switched off here" });
                if (speech.transcriber.kind === "cloud" && !s.allowCloud) return reply.code(409).send({ error: "no consent to use a cloud model" });
                const language = (request.query as { language?: string }).language;
                admitted.set(request, { call, ...(language && /^[a-z]{2,3}$/.test(language) ? { language } : {}) });
              },
            },
            (socket, request) => {
              const who = admitted.get(request);
              if (!who) return void socket.close(1008, "not allowed");
              const orgSettings = settingsOf(orgOf(who.call));
              // "browser" is transcribed on the client; a socket client that still connects gets auto.
              const transcriber =
                orgSettings.speechModel && orgSettings.speechModel !== BROWSER_SPEECH_MODEL && speech.transcriber.withModel
                  ? speech.transcriber.withModel(orgSettings.speechModel)
                  : speech.transcriber;
              const usage = (ms: number, audioBytes: number, text: string, error?: unknown) =>
                record({
                  task: "dictation",
                  provider: transcriber.id,
                  model: transcriber.model,
                  kind: transcriber.kind,
                  ms,
                  inputChars: audioBytes,
                  outputChars: text.length,
                  ok: !error,
                  ...(error ? { error: error instanceof Error ? error.name : "Error" } : {}),
                  context: { org: orgOf(who.call), user: who.call.userId },
                });
              new MicdropServer(socket as never, { stt: new TranscriberSTT(transcriber, who.language, usage) });
            },
          );
        });
      }

      ctx.routes((app) => {
        // Client telemetry ingestion (OpenTelemetry-shaped spans from the browser).
        app.post("/telemetry", async (request, reply) => {
          const call = ctx.requireCall(request, reply);
          if (!call) return;
          const body = request.body as { spans?: unknown } | undefined;
          const rawSpans = Array.isArray(body?.spans) ? body.spans.slice(0, 50) : [];
          const spans = rawSpans.flatMap((s) => {
            const clean = sanitizeSpan(s);
            return clean ? [{ ...clean, attributes: { ...clean.attributes, uid: call.userId, org: orgOf(call) } }] : [];
          });
          for (const span of spans) recentTelemetry.push(span);
          if (recentTelemetry.length > 500) recentTelemetry.splice(0, recentTelemetry.length - 500);
          if (spans.length) console.info(`[ai-telemetry] ${spans.length} span(s) from user ${call.userId}: ${spans.map((s) => s.name).join(", ")}`);
          const otlp = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
          if (otlp && spans.length) {
            const base = otlp.replace(/\/$/, "");
            const url = base.endsWith("/v1/traces") ? base : `${base}/v1/traces`;
            void fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(toOtlpTraces(spans)) }).catch(
              () => undefined,
            );
          }
          return reply.code(204).send();
        });
        app.post("/stream", async (request, reply) => {
          const call = ctx.requireCall(request, reply);
          if (!call) return;
          if (!(await ctx.can(call, "ai:draft"))) return reply.code(403).send({ error: "not allowed" });
          const parsed = draftInput.safeParse(request.body);
          if (!parsed.success) return reply.code(400).send({ error: "invalid input" });
          try {
            const { t, allowCloud, model, context } = prepare(call, parsed.data.task);
            if (!assistant.providerFor({ allowCloud, model })) throw new AiUnavailableError();
            const [knowledge, about] = await Promise.all([knowledgeFor(call, parsed.data), aboutFor(call, parsed.data)]);
            const stream = assistant.stream(t, { ...parsed.data, knowledge, context: about }, { allowCloud, model, context });
            return reply
              .type("text/plain; charset=utf-8")
              .header("cache-control", "no-store")
              .header("x-ai-sources", encodeURIComponent(JSON.stringify(knowledge.map(toSource))))
              .send(Readable.from(stream));
          } catch (error) {
            const e = asOperationError(error);
            if (e instanceof OperationError) return reply.code(e.status).send({ error: e.message });
            throw e;
          }
        });
        // A conversation's next answer as it's written; what `chat` returns besides the text comes in headers.
        app.post("/chat/stream", async (request, reply) => {
          const call = ctx.requireCall(request, reply);
          if (!call) return;
          if (!(await ctx.can(call, "ai:chat"))) return reply.code(403).send({ error: "not allowed" });
          const parsed = chatInput.safeParse(request.body);
          if (!parsed.success) return reply.code(400).send({ error: "invalid input" });
          try {
            const turn = await prepareTurn(call, parsed.data);
            const provider = assistant.providerFor({ allowCloud: turn.options.allowCloud, model: turn.options.model });
            if (!provider) throw new AiUnavailableError();
            const conversationId = keptFor(call, parsed.data);
            const started = Date.now();
            // Kept once the whole answer is written; a failed one leaves a new conversation out.
            async function* written() {
              let text = "";
              try {
                for await (const piece of assistant.streamChat(turn.t, turn.input, turn.options)) {
                  text += piece;
                  yield piece;
                }
              } catch (error) {
                if (conversationId !== null && !parsed.data!.conversationId) dropIfEmpty(conversationId);
                throw error;
              }
              if (conversationId !== null)
                keep(conversationId, parsed.data!, {
                  text: uncited(text.trim(), turn.input.knowledge.length),
                  provider: provider!.id,
                  model: provider!.model,
                  kind: provider!.kind,
                  ms: Date.now() - started,
                  ...turn.about,
                });
            }
            return reply
              .type("text/plain; charset=utf-8")
              .header("cache-control", "no-store")
              .header("x-ai-turn", encodeURIComponent(JSON.stringify({ ...turn.about, conversationId })))
              .send(Readable.from(written()));
          } catch (error) {
            const e = asOperationError(error);
            if (e instanceof OperationError) return reply.code(e.status).send({ error: e.message });
            throw e;
          }
        });
      });

      return {
        queries: {
          conversations: (call) =>
            db
              .select()
              .from(aiConversation)
              .where(and(eq(aiConversation.orgId, orgOf(call)), eq(aiConversation.userId, call.userId), gte(aiConversation.updatedAt, now() - keepMs)))
              .orderBy(desc(aiConversation.updatedAt), desc(aiConversation.id))
              .limit(100)
              .all()
              .map(summary),
          conversation: (call, { id }) => {
            const row = ownConversation(call, id);
            return { ...summary(row), context: json<string[]>(row.context, []), messages: json(row.messages, []) };
          },
          automation: automation.catalog,
          status: (call) => {
            const s = settingsOf(orgOf(call));
            return {
              enabled: s.enabled,
              allowCloud: s.allowCloud,
              provider: s.enabled ? assistant.providerFor({ allowCloud: s.allowCloud, model: s.textModel ?? undefined }) : null,
              cloudAvailable: options.providers.some((p) => p.kind === "cloud") || options.speech?.transcriber.kind === "cloud",
              speech: options.speech
                ? {
                    enabled: s.enabled && !s.disabledTasks.includes("dictation") && (options.speech.transcriber.kind === "local" || s.allowCloud),
                    kind: options.speech.transcriber.kind,
                    model:
                      s.speechModel && options.speech.transcriber.withModel
                        ? options.speech.transcriber.withModel(s.speechModel).model
                        : options.speech.transcriber.model,
                  }
                : null,
              tasks: Object.entries(options.tasks).map(([key, t]) => ({ key, label: t.label, enabled: !s.disabledTasks.includes(key) })),
              knowledge: allowed(call, sources).length > 0,
              context: allowed(call, contextSources).length > 0,
              sources: [
                ...contextSources.map((c) => ({ id: c.id, kind: "context" as const, enabled: !s.disabledSources.includes(c.id) })),
                ...sources.map((c) => ({ id: c.id, kind: "knowledge" as const, enabled: !s.disabledSources.includes(c.id) })),
              ],
              consentTypes: [...(options.consent?.types ?? [])],
              subjects: s.subjects,
            };
          },
          prompts: async (call, { language }) => {
            const manager = await ctx.can(call, "ai:manage");
            const rows = db
              .select()
              .from(aiPrompt)
              .where(and(eq(aiPrompt.orgId, orgOf(call)), or(isNull(aiPrompt.ownerId), eq(aiPrompt.ownerId, call.userId))))
              .orderBy(asc(aiPrompt.name))
              .all();
            const builtin: Prompt = {
              key: "assistant",
              name: pick(assistantName, language),
              description: pick(assistantDescription, language),
              system: null,
              scope: "builtin",
              editable: false,
              knowledge: sources.length > 0,
              tags: [],
            };
            const app = Object.entries(options.tasks).map(([key, t]): Prompt => ({
              key: `task:${key}`,
              name: t.label,
              description: "",
              system: null,
              scope: "app",
              editable: false,
              knowledge: false,
              tags: [],
            }));
            const own = rows.map((r) => promptOf(r, call.userId, manager));
            return [builtin, ...app, ...own.filter((p) => p.scope === "org"), ...own.filter((p) => p.scope === "mine")];
          },
          consent: (call, { refs }) => consentOf(call, refs),
          findContext: async (call, { query, refs, language }) => {
            if (!refs?.length && !query) return [];
            if (refs?.length) {
              const { use } = await screen(call, refs);
              return merged(await contextOf(call, { refs: use, language }))
                .filter((item) => use.includes(item.ref))
                .map(toContextRef);
            }
            // By name: the record lookups (light, the same search as every picker), and context sources without one.
            const use = ctx.use as unknown as (c: AnyContract) => { queries: { lookup(call: Caller, input: LookupInput): Promise<LookupItem[]> } };
            const looked = await Promise.all(
              allowed(call, lookupSources).map((c) =>
                use(c)
                  .queries.lookup(call, { query, language, limit: 10 })
                  .catch(() => [] as LookupItem[]),
              ),
            );
            const rest = allowed(call, contextSources).filter((c) => !hasLookup(c));
            const searched = rest.length ? merged(await contextOf(call, { query, language, limit: 10 }, rest)) : [];
            const found = [...looked.flat().map((i) => ({ ref: i.ref, title: `${i.typeLabel} ${i.label}`, link: null })), ...searched.map(toContextRef)];
            // Records whose subject said no (or hasn't said yes) can't be attached, so they aren't offered.
            const ok = (
              await screen(
                call,
                found.map((f) => f.ref),
              )
            ).use;
            return [...new Map(found.filter((f) => ok.includes(f.ref)).map((f) => [f.ref, f])).values()].slice(0, 10);
          },
          settings: (call) => settingsOf(orgOf(call)),
          models: async () => ({ available: await availableModels() }),
          telemetry: async (call) => {
            const manager = await ctx.can(call, "ai:manage");
            const orgId = orgOf(call);
            return {
              spans: recentTelemetry
                .filter((s) => manager || s.attributes.uid === call.userId)
                .filter((s) => !manager || s.attributes.org === orgId)
                .slice(-100)
                .reverse(),
            };
          },
          usage: async (call, { days = 30 }) => {
            await manager(call);
            const rows = db
              .select()
              .from(aiUsage)
              .where(and(eq(aiUsage.orgId, orgOf(call)), gte(aiUsage.createdAt, now() - days * 86_400_000)))
              .all();
            const groups = new Map<string, typeof rows>();
            for (const r of rows) groups.set(`${r.task}|${r.provider}|${r.kind}`, [...(groups.get(`${r.task}|${r.provider}|${r.kind}`) ?? []), r]);
            return [...groups.values()].map((g) => ({
              task: g[0]!.task,
              provider: g[0]!.provider,
              kind: g[0]!.kind,
              calls: g.length,
              failed: g.filter((r) => !r.ok).length,
              avgMs: Math.round(g.reduce((s, r) => s + r.ms, 0) / g.length),
              inputChars: g.reduce((s, r) => s + r.inputChars, 0),
              outputChars: g.reduce((s, r) => s + r.outputChars, 0),
            }));
          },
        },
        commands: {
          draft: async (call, input) => {
            const { t, allowCloud, model, context } = prepare(call, input.task);
            const [knowledge, about] = await Promise.all([knowledgeFor(call, input), aboutFor(call, input)]);
            try {
              const d = await assistant.draft(t, { ...input, knowledge, context: about }, { allowCloud, model, context });
              return { text: d.text, provider: d.provider, model: d.model, kind: d.kind, ms: d.ms, sources: knowledge.map(toSource) };
            } catch (error) {
              throw asOperationError(error);
            }
          },
          ask: async (call, { question, language, tags, refs }) => {
            const knowledge = await gather(call, { query: question, language, ...(tags ? { tags } : {}), ...(refs ? { refs } : {}) });
            const general = !knowledge.length;
            // Nothing on it and the app wants pages only: say so without asking a model.
            if (general && options.answerFallback === "none") return { text: "", sources: [], general, provider: null, model: null, kind: null, ms: 0 };
            const { t, allowCloud, model, context } = prepare(call, general ? generalTask : answerTask);
            try {
              const d = await assistant.draft(t, { language, instruction: question, knowledge }, { allowCloud, model, context });
              return {
                text: uncited(d.text, knowledge.length),
                provider: d.provider,
                model: d.model,
                kind: d.kind,
                ms: d.ms,
                sources: knowledge.map(toSource),
                general,
              };
            } catch (error) {
              throw asOperationError(error);
            }
          },
          chat: (call, input) => converse(call, input),
          removeConversation: (call, { id }) => {
            db.delete(aiConversation)
              .where(eq(aiConversation.id, ownConversation(call, id).id))
              .run();
            return { ok: true as const };
          },
          automate: automation.automate,
          savePrompt: async (call, { id, name, description = "", system, scope, knowledge = false, tags = [] }) => {
            if (scope === "org") await manager(call);
            const orgId = orgOf(call);
            const values = {
              name,
              description,
              system,
              ownerId: scope === "org" ? null : call.userId,
              knowledge,
              knowledgeTags: JSON.stringify(tags),
              updatedAt: now(),
            };
            let rowId = id;
            if (id === undefined) {
              rowId = Number(
                db
                  .insert(aiPrompt)
                  .values({ ...values, orgId, createdBy: call.userId, createdAt: now() })
                  .run().lastInsertRowid,
              );
            } else {
              const row = visiblePrompt(call, id);
              if (!row) throw new OperationError(404, "no such prompt");
              // The org's prompts are the managers'; moving one between org and mine needs it too.
              if (row.ownerId === null || scope === "org") await manager(call);
              db.update(aiPrompt).set(values).where(eq(aiPrompt.id, id)).run();
            }
            return promptOf(visiblePrompt(call, rowId!)!, call.userId, await ctx.can(call, "ai:manage"));
          },
          removePrompt: async (call, { id }) => {
            const row = visiblePrompt(call, id);
            if (!row) throw new OperationError(404, "no such prompt");
            if (row.ownerId === null) await manager(call);
            db.delete(aiPrompt).where(eq(aiPrompt.id, id)).run();
            return { ok: true as const };
          },
          forget: (_call, { ref }) => ({
            removed: db
              .delete(aiConversation)
              .where(like(aiConversation.context, `%${JSON.stringify(ref)}%`))
              .run().changes,
          }),
          saveSettings: async (call, { enabled, allowCloud, textModel, speechModel, consentText, disabledTasks, disabledSources, subjects }) => {
            await manager(call);
            const orgId = orgOf(call);
            const before = settingsOf(orgId);
            if (allowCloud && !options.providers.some((p) => p.kind === "cloud") && options.speech?.transcriber.kind !== "cloud")
              throw new OperationError(400, "there is no cloud model to allow");
            if (allowCloud && !before.allowCloud && !consentText?.trim())
              throw new OperationError(400, "allowing a cloud model needs the consent text that was agreed to");
            // Consent is recorded when it's given, and cleared when it's withdrawn.
            const consent = allowCloud
              ? before.allowCloud
                ? {}
                : { consentBy: call.userId, consentAt: now(), consentText: consentText!.trim() }
              : { consentBy: null, consentAt: null, consentText: null };
            const how = {
              disabledTasks: JSON.stringify(disabledTasks ?? before.disabledTasks),
              disabledSources: JSON.stringify(disabledSources ?? before.disabledSources),
              subjects: subjects ?? before.subjects,
              // Omit = keep the org's choice; null = back to auto.
              ...(textModel !== undefined ? { textModel } : {}),
              ...(speechModel !== undefined ? { speechModel } : {}),
            };
            db.insert(aiSetting)
              .values({ orgId, enabled, allowCloud, ...consent, ...how })
              .onConflictDoUpdate({ target: aiSetting.orgId, set: { enabled, allowCloud, ...consent, ...how } })
              .run();
            return settingsOf(orgId);
          },
        },
      };
    },
  });
}
