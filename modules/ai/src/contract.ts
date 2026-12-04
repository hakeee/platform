import { component, defineContract } from "@hakeee/module-host";
import { z } from "zod";

export const draftInput = z.object({
  task: z.string().max(60),
  language: z.string().regex(/^[a-z]{2,3}$/),
  facts: z.record(z.string().max(40), z.union([z.string().max(2000), z.number(), z.null()])).optional(),
  material: z.array(z.string().max(5000)).max(50).optional(),
  instruction: z.string().max(500).optional(),
});

export const draftDto = z.object({ text: z.string(), provider: z.string(), model: z.string(), kind: z.enum(["local", "cloud"]), ms: z.number() });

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
  /** Called with the draft, for the person to edit before saving. */
  onDraft: (text: string) => void;
  /** The button's text; default "Draft with AI". */
  label?: string;
}

/**
 * AI drafting for an org: which tasks exist (registered by the app), whether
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
  },
  components: {
    /** Drafts a text for an editor; shows nothing while AI is off or no model is available. */
    DraftButton: component<DraftButtonProps>(),
  },
  commands: {
    draft: { input: draftInput, output: draftDto, vault: false },
    saveSettings: { input: z.object({ enabled: z.boolean(), allowCloud: z.boolean(), consentText: z.string().max(2000).optional() }), output: settingsDto, vault: false },
  },
});
