import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { z } from "zod";

export const draftInput = z.object({
  task: z.string().max(60),
  language: z.string().regex(/^[a-z]{2,3}$/),
  facts: z.record(z.string().max(40), z.union([z.string().max(2000), z.number(), z.null()])).optional(),
  material: z.array(z.string().max(5000)).max(50).optional(),
  instruction: z.string().max(500).optional(),
  /** Draw on the knowledge base (`createAiServer({ knowledge })`): search it for `query` (default the instruction and facts), only `tags`, or exactly the `refs`. */
  knowledge: z
    .object({
      query: z.string().max(2000).optional(),
      tags: z.array(z.string().max(40)).max(20).optional(),
      refs: z.array(z.string().max(80)).max(50).optional(),
    })
    .optional(),
  /**
   * The records the draft is about (`client:4`): what the context sources say about them goes along, and a
   * subject that hasn't agreed to AI (`createAiServer({ consent })`) stops the draft.
   */
  about: z.array(z.string().max(80)).max(20).optional(),
});

/** A record the AI drew on: shown as "based on", linked to its page when the source has one. */
export const sourceDto = z.object({
  ref: z.string(),
  title: z.string(),
  heading: z.string().nullable(),
  link: z.object({ module: z.string(), page: z.string(), params: z.record(z.string(), z.union([z.string(), z.number()])) }).nullable(),
});
export type Source = z.infer<typeof sourceDto>;

export const draftDto = z.object({
  text: z.string(),
  provider: z.string(),
  model: z.string(),
  kind: z.enum(["local", "cloud"]),
  ms: z.number(),
  sources: z.array(sourceDto),
});

export const answerDto = z.object({
  /** Empty only when the knowledge base has nothing on it and the app answers from it only (`answerFallback: "none"`). */
  text: z.string(),
  /** The passages given to the model, in the order its [1], [2]… cite them. */
  sources: z.array(sourceDto),
  /** Nothing in the knowledge base: the answer is the model's general knowledge. */
  general: z.boolean(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  kind: z.enum(["local", "cloud"]).nullable(),
  ms: z.number(),
});
export type Answer = z.infer<typeof answerDto>;

/**
 * A system prompt to start a conversation with: the built-in assistant, one
 * of the app's tasks, or one people wrote for the org or themselves.
 */
export const promptDto = z.object({
  /** `assistant`, `task:<key>` or `prompt:<id>`. */
  key: z.string(),
  name: z.string(),
  description: z.string(),
  /** The instructions, for prompts people wrote (null for built-in ones and the app's). */
  system: z.string().nullable(),
  scope: z.enum(["builtin", "app", "org", "mine"]),
  /** The caller may change or remove it. */
  editable: z.boolean(),
  /** Draws on the knowledge base by default, only pages with `tags` if any. */
  knowledge: z.boolean(),
  tags: z.array(z.string()),
});
export type Prompt = z.infer<typeof promptDto>;

export const savePromptInput = z.object({
  /** Changes this one; else a new prompt. */
  id: z.number().int().optional(),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).optional(),
  system: z.string().trim().min(1).max(4000),
  /** `org`: everyone in the org sees it (needs ai:manage); `mine`: only me. */
  scope: z.enum(["org", "mine"]),
  knowledge: z.boolean().optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
});

/** One turn of a conversation. */
export const chatTurn = z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(20_000) });
export type ChatTurn = z.infer<typeof chatTurn>;

export const chatInput = z.object({
  /** A prompt's key (`prompts`); default the built-in assistant. */
  prompt: z.string().max(80).optional(),
  language: z.string().regex(/^[a-z]{2,3}$/),
  /** The conversation so far, ending with the person's message (a question, or "shorter" to refine the last answer). */
  messages: z.array(chatTurn).min(1).max(40),
  /** Records it's about (`client:4`), read from the context sources as the caller. */
  context: z.array(z.string().max(80)).max(20).optional(),
  /** Draw on the knowledge base (searched with the person's messages); default the prompt's setting. */
  knowledge: z
    .object({
      enabled: z.boolean(),
      tags: z.array(z.string().max(40)).max(20).optional(),
      refs: z.array(z.string().max(80)).max(50).optional(),
    })
    .optional(),
  /** Keep the conversation (the caller's own, `conversations`): a new one, or this one carried on. */
  save: z.boolean().optional(),
  conversationId: z.number().int().optional(),
});

/** A record a conversation was about, as its source named it. */
export const contextRefDto = z.object({
  ref: z.string(),
  title: z.string(),
  link: sourceDto.shape.link,
});
export type ContextRef = z.infer<typeof contextRefDto>;

export const chatDto = answerDto.extend({
  /** The records given to the model (a record can come with several items: the client, the notes about them). */
  context: z.array(contextRefDto),
  /** Records attached but left out: their subject hasn't agreed to AI. */
  withheld: z.array(z.string()).optional(),
  /** Where the turn was kept, when saved. */
  conversationId: z.number().nullable().optional(),
});
export type ChatReply = z.infer<typeof chatDto>;

/** A kept turn: the person's message, or an answer with what it drew on. */
export const savedTurn = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  reply: chatDto.omit({ text: true, conversationId: true }).nullable(),
});
export const conversationSummary = z.object({ id: z.number(), title: z.string(), prompt: z.string(), turns: z.number(), updatedAt: z.string() });
export type ConversationSummary = z.infer<typeof conversationSummary>;
export const conversationDto = conversationSummary.extend({ context: z.array(z.string()), messages: z.array(savedTurn) });
export type Conversation = z.infer<typeof conversationDto>;

/**
 * How people's own say works (the app's `consent`, e.g. clients): `optIn`, their details go to AI only once they
 * said yes; `optOut`, unless they said no.
 */
export const subjectsMode = z.enum(["optIn", "optOut"]);

/** Whether AI may use a record's details, and what its subject said (null: not asked). */
export const consentDto = z.object({ ref: z.string(), allowed: z.boolean(), given: z.boolean().nullable() });
export type Consent = z.infer<typeof consentDto>;

export const settingsDto = z.object({
  enabled: z.boolean(),
  /** The org agreed to send text to a cloud model. */
  allowCloud: z.boolean(),
  /** The org's model-picker choice for text drafts (router id "provider/model"), or null for auto. */
  textModel: z.string().nullable(),
  /** The org's model-picker choice for dictation (router id), or null for auto. */
  speechModel: z.string().nullable(),
  /** The app's tasks switched off in this org (their buttons go). */
  disabledTasks: z.array(z.string()),
  /** Sources (contract ids) the AI may not read in this org. */
  disabledSources: z.array(z.string()),
  subjects: subjectsMode,
  consentBy: z.number().nullable(),
  consentAt: z.string().nullable(),
  consentText: z.string().nullable(),
});

/** The speech picker choice that runs dictation in the browser (no server model): the page downloads a Whisper model once (cached by the browser) and transcribes locally. */
export const BROWSER_SPEECH_MODEL = "browser";

/** One model the picker can offer (from the AI router / the app's providers). */
export const availableModelDto = z.object({
  /** Router-style id: "ollama/qwen3.5:9b", "llama/omni", "whispercpp/ggml-large-v3-turbo-q5_0". */
  id: z.string(),
  provider: z.string(),
  model: z.string(),
  /** Any of "chat" | "vision" | "audio" | "embeddings". */
  modalities: z.array(z.string()),
  /** False when loadable on demand but not started; null when unknown. */
  started: z.boolean().nullable(),
});
export type AvailableModel = z.infer<typeof availableModelDto>;

/** One client telemetry span (OpenTelemetry-shaped), as stored by the /ai/telemetry route. */
export const telemetrySpanDto = z.object({
  traceId: z.string(),
  spanId: z.string(),
  parentSpanId: z.string().optional(),
  name: z.string(),
  startTimeUnixMs: z.number(),
  endTimeUnixMs: z.number().nullable(),
  status: z.enum(["ok", "error", "unset"]),
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  events: z.array(z.object({ name: z.string(), timeUnixMs: z.number(), attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) })),
});
export type TelemetrySpanDto = z.infer<typeof telemetrySpanDto>;

/** No props: the component reads this browser's saved AI settings itself. */
export interface MyAiSettingsProps {}

/** Props of the "draft with AI" button another module's editor shows. */
export interface DraftButtonProps {
  /** One of the app's tasks (`createAiServer({ tasks })`). */
  task: string;
  /** What the draft is about; the task decides which facts it reads. */
  facts?: Readonly<Record<string, string | number | null>>;
  /** Earlier texts to draw on (the last notes). */
  material?: readonly string[];
  instruction?: string;
  /**
   * Draw on the knowledge base: `true` searches it with the instruction and
   * facts; or search for `query`, only pages with `tags`, or exactly `refs`.
   * The pages used are shown under the button.
   */
  knowledge?: boolean | { query?: string; tags?: readonly string[]; refs?: readonly string[] };
  /** The language to write in (a note for a client in theirs); default the page's. */
  language?: string;
  /** Called with the draft, for the person to edit before saving. */
  onDraft: (text: string, sources: readonly Source[]) => void;
  /** The button's text; default "Draft with AI". */
  label?: string;
  /** The records it's about (`["client:4"]`): their records go along; without their subject's yes, the button says why it can't. */
  about?: readonly string[];
}

/** Props of the "speak instead of typing" button next to a text field. */
export interface DictateButtonProps {
  /** Each finished sentence, as it's recognised: the field adds it to its text. */
  onText: (text: string) => void;
  /** The language spoken; default the page's. */
  language?: string;
  /** The button's text; default "Dictate". */
  label?: string;
  /**
   * Start listening as soon as the button appears (for a mic button that itself opened the sheet it
   * sits in — its press is the gesture). The press still stops it, like any manual start.
   */
  autoStart?: boolean;
}

/** Props of the assistant panel: pick a prompt, attach records, ask and refine. */
export interface AssistantProps {
  /** Records the conversation is about, attached from the start (`["client:4"]`); people can add and remove more. */
  context?: readonly string[];
  /** The prompt picked at first (a key from `prompts`). */
  prompt?: string;
  /** Only knowledge-base pages with these tags. */
  tags?: readonly string[];
  /** Shows "Use this" under answers: put the text into the page's editor. */
  onUse?: (text: string) => void;
  /** A heading over the panel; none by default. */
  title?: string;
  /** Keep conversations for the person, to come back to (`conversations`). Default true. */
  save?: boolean;
}

/** Props of the "ask the knowledge base" panel. */
export interface AskKnowledgeProps {
  /** Only pages with these tags. */
  tags?: readonly string[];
  /** A heading over the panel; none by default. */
  title?: string;
}

/**
 * AI drafting for an org, conversations with system prompts people pick or
 * write (about the app's records: modules with a `context` query), and
 * questions answered from its knowledge base
 * (modules with a `knowledge` query, e.g. snippets' pages; searched as the
 * caller, so the AI sees only what they could open). Which tasks exist (registered by the app), whether
 * AI is on, and whether text may go to a cloud model (an explicit, recorded
 * consent per org; local models need none). Every call is logged with sizes
 * and timings, never text. Output is always a draft for a person to edit.
 * Streaming: `POST <module prefix>/ai/stream` with the `draft` input, and
 * `POST <module prefix>/ai/chat/stream` with the `chat` input (sources and
 * attached records in the `x-ai-turn` header, URI-encoded JSON).
 */
export const aiContract = defineContract({
  id: "ai",
  version: 2,
  /** Changing the org's AI settings and consent, and reading usage. */
  actions: ["manage"],
  queries: {
    /** The caller's kept conversations, newest first (each person sees only their own). */
    conversations: { input: z.object({}), output: z.array(conversationSummary), vault: false },
    conversation: { input: z.object({ id: z.number().int() }), output: conversationDto, vault: false },
    /** For rules (`createRulesServer({ automation: [aiContract] })`): writing a text with a prompt, about the event's record. */
    automation: automationQuery,
    status: {
      input: z.object({}),
      output: z.object({
        enabled: z.boolean(),
        allowCloud: z.boolean(),
        /** The model a draft would use now, or null (AI off or no provider allowed). */
        provider: z.object({ id: z.string(), kind: z.enum(["local", "cloud"]), model: z.string() }).nullable(),
        /** Whether the app has a cloud model at all (without one, there's nothing to allow). */
        cloudAvailable: z.boolean(),
        /** Speaking instead of typing (`createAiServer({ speech })`): null when the app has no speech model; else whether it's on here. */
        speech: z.object({ enabled: z.boolean(), kind: z.enum(["local", "cloud"]), model: z.string() }).nullable(),
        tasks: z.array(z.object({ key: z.string(), label: z.string(), enabled: z.boolean() })),
        /** Whether there's a knowledge base to draw on (an enabled source). */
        knowledge: z.boolean(),
        /** Whether conversations can be about the app's records (an enabled context source). */
        context: z.boolean(),
        /** Every source the AI could read, and whether this org lets it. */
        sources: z.array(z.object({ id: z.string(), kind: z.enum(["context", "knowledge"]), enabled: z.boolean() })),
        /** The record types whose subjects decide about AI (`client`), and how. Empty: the app asks nobody. */
        consentTypes: z.array(z.string()),
        subjects: subjectsMode,
      }),
      vault: false,
    },
    settings: { input: z.object({}), output: settingsDto, vault: false },
    /** The models the settings picker can offer right now (router discovery, or the app's configured models). */
    models: { input: z.object({}), output: z.object({ available: z.array(availableModelDto) }), vault: false },
    /** Recent client telemetry spans (own spans for everyone; all spans for ai:manage). Ingested via POST /ai/telemetry. */
    telemetry: { input: z.object({}), output: z.object({ spans: z.array(telemetrySpanDto) }), vault: false },
    /** The prompts the caller can start with: the built-in assistant, the app's tasks, the org's and their own. */
    prompts: { input: z.object({ language: z.string().regex(/^[a-z]{2,3}$/) }), output: z.array(promptDto), vault: false },
    /** Whether AI may use these records' details (their subjects' say, as the org counts it). */
    consent: { input: z.object({ refs: z.array(z.string().max(80)).max(50) }), output: z.array(consentDto), vault: false },
    /** Records to attach to a conversation, found by name in the context sources, or named by `refs` (for their titles). */
    findContext: {
      input: z.object({
        query: z.string().trim().max(200).optional(),
        refs: z.array(z.string().max(80)).max(20).optional(),
        language: z.string().regex(/^[a-z]{2,3}$/),
      }),
      output: z.array(contextRefDto),
      vault: false,
    },
    usage: {
      input: z.object({ days: z.number().int().min(1).max(366).optional() }),
      output: z.array(
        z.object({
          task: z.string(),
          provider: z.string(),
          kind: z.string(),
          calls: z.number(),
          failed: z.number(),
          avgMs: z.number(),
          inputChars: z.number(),
          outputChars: z.number(),
        }),
      ),
      vault: false,
    },
  },
  pages: {
    /** AI on or off for the org, consent for cloud models, usage. From `@hakeee/module-ai/web`. */
    settings: { path: "/ai", params: z.object({}) },
    /** Questions to the knowledge base, answered with the pages they come from. */
    ask: { path: "/ai/ask", params: z.object({}) },
    /** The org's and my own system prompts. */
    prompts: { path: "/ai/prompts", params: z.object({}) },
  },
  components: {
    /** Drafts a text for an editor; shows nothing while AI is off or no model is available. */
    DraftButton: component<DraftButtonProps>(),
    /** Speak instead of typing into a field: the voice is turned into text by the app's speech model, nothing kept. */
    DictateButton: component<DictateButtonProps>(),
    /** A question box answering from the knowledge base, citing its pages; nothing while AI is off or there's no knowledge base. */
    AskKnowledge: component<AskKnowledgeProps>(),
    /** A conversation with a picked prompt, about attached records, drawing on the knowledge base; answers can be refined and used. */
    Assistant: component<AssistantProps>(),
    /** This browser's own AI settings: dictation source (browser-local/server/auto), cloud opt-out, browser model cache. */
    MyAiSettings: component<MyAiSettingsProps>(),
  },
  commands: {
    draft: { input: draftInput, output: draftDto, vault: false },
    /**
     * Answers a question from the knowledge base, citing the passages; what
     * they don't cover follows "In general:". With nothing in it, a general
     * answer (`general: true`), unless the app set `answerFallback: "none"`.
     */
    ask: {
      input: z.object({
        question: z.string().trim().min(1).max(1000),
        language: z.string().regex(/^[a-z]{2,3}$/),
        tags: z.array(z.string().max(40)).max(20).optional(),
        refs: z.array(z.string().max(80)).max(50).optional(),
      }),
      output: answerDto,
      vault: false,
    },
    /**
     * One turn of a conversation: the prompt's instructions, the attached
     * records (`context`) and the knowledge base's passages for the person's
     * messages, then the turns. Answers cite passages like ask's.
     */
    chat: { input: chatInput, output: chatDto, vault: false },
    /** Deletes one of the caller's kept conversations. */
    removeConversation: { input: z.object({ id: z.number().int() }), output: z.object({ ok: z.literal(true) }), vault: false },
    /** Rules' actions: write with AI (a draft, a summary, a digest), as the automation account; the text goes to the next action as `{last.text}`. */
    automate: automateCommand,
    savePrompt: { input: savePromptInput, output: promptDto, vault: false },
    removePrompt: { input: z.object({ id: z.number().int() }), output: z.object({ ok: z.literal(true) }), vault: false },
    /** Drops the kept conversations about a record (its subject withdrew their yes); for the app, not people. */
    forget: { input: z.object({ ref: z.string().max(80) }), output: z.object({ removed: z.number() }), vault: false, serverOnly: true },
    saveSettings: {
      input: z.object({
        enabled: z.boolean(),
        allowCloud: z.boolean(),
        /** Picker choice for text; omit to keep, null for auto. */
        textModel: z.string().max(200).nullable().optional(),
        /** Picker choice for dictation; omit to keep, null for auto. */
        speechModel: z.string().max(200).nullable().optional(),
        consentText: z.string().max(2000).optional(),
        disabledTasks: z.array(z.string().max(60)).max(100).optional(),
        disabledSources: z.array(z.string().max(60)).max(100).optional(),
        subjects: subjectsMode.optional(),
      }),
      output: settingsDto,
      vault: false,
    },
  },
});
