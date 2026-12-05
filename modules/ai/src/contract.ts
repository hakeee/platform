import { component, defineContract } from "@hakeee/module-host";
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
});

/** A record the AI drew on: shown as "based on", linked to its page when the source has one. */
export const sourceDto = z.object({
  ref: z.string(),
  title: z.string(),
  heading: z.string().nullable(),
  link: z.object({ module: z.string(), page: z.string(), params: z.record(z.string(), z.union([z.string(), z.number()])) }).nullable(),
});
export type Source = z.infer<typeof sourceDto>;

export const draftDto = z.object({ text: z.string(), provider: z.string(), model: z.string(), kind: z.enum(["local", "cloud"]), ms: z.number(), sources: z.array(sourceDto) });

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

export const settingsDto = z.object({
  enabled: z.boolean(),
  /** The org agreed to send text to a cloud model. */
  allowCloud: z.boolean(),
  consentBy: z.number().nullable(),
  consentAt: z.string().nullable(),
  consentText: z.string().nullable(),
});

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
  /** Called with the draft, for the person to edit before saving. */
  onDraft: (text: string, sources: readonly Source[]) => void;
  /** The button's text; default "Draft with AI". */
  label?: string;
}

/** Props of the "ask the knowledge base" panel. */
export interface AskKnowledgeProps {
  /** Only pages with these tags. */
  tags?: readonly string[];
  /** A heading over the panel; none by default. */
  title?: string;
}

/**
 * AI drafting for an org, and questions answered from its knowledge base
 * (modules with a `knowledge` query, e.g. snippets' pages; searched as the
 * caller, so the AI sees only what they could open). Which tasks exist (registered by the app), whether
 * AI is on, and whether text may go to a cloud model (an explicit, recorded
 * consent per org; local models need none). Every call is logged with sizes
 * and timings, never text. Output is always a draft for a person to edit.
 * Streaming: `POST <module prefix>/ai/stream` with the `draft` input.
 */
export const aiContract = defineContract({
  id: "ai",
  version: 1,
  /** Changing the org's AI settings and consent, and reading usage. */
  actions: ["manage"],
  queries: {
    status: {
      input: z.object({}),
      output: z.object({
        enabled: z.boolean(),
        allowCloud: z.boolean(),
        /** The model a draft would use now, or null (AI off or no provider allowed). */
        provider: z.object({ id: z.string(), kind: z.enum(["local", "cloud"]), model: z.string() }).nullable(),
        tasks: z.array(z.object({ key: z.string(), label: z.string() })),
        /** Whether there's a knowledge base to draw on. */
        knowledge: z.boolean(),
      }),
      vault: false,
    },
    settings: { input: z.object({}), output: settingsDto, vault: false },
    usage: {
      input: z.object({ days: z.number().int().min(1).max(366).optional() }),
      output: z.array(z.object({ task: z.string(), provider: z.string(), kind: z.string(), calls: z.number(), failed: z.number(), avgMs: z.number(), inputChars: z.number(), outputChars: z.number() })),
      vault: false,
    },
  },
  pages: {
    /** AI on or off for the org, consent for cloud models, usage. From `@hakeee/module-ai/web`. */
    settings: { path: "/ai", params: z.object({}) },
    /** Questions to the knowledge base, answered with the pages they come from. */
    ask: { path: "/ai/ask", params: z.object({}) },
  },
  components: {
    /** Drafts a text for an editor; shows nothing while AI is off or no model is available. */
    DraftButton: component<DraftButtonProps>(),
    /** A question box answering from the knowledge base, citing its pages; nothing while AI is off or there's no knowledge base. */
    AskKnowledge: component<AskKnowledgeProps>(),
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
    saveSettings: { input: z.object({ enabled: z.boolean(), allowCloud: z.boolean(), consentText: z.string().max(2000).optional() }), output: settingsDto, vault: false },
  },
});
