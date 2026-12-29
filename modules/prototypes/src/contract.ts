import { component, defineContract } from "@hakeee/module-host";
import { measureQuery, metricsQuery } from "@hakeee/module-kit/metrics";
import { applySuggestionCommand, revertSuggestionCommand, suggestionsQuery } from "@hakeee/module-kit/suggestions";
import { z } from "zod";
import { BRIDGE_OPS, bundleDto, grant } from "./bundle.js";

export { bundleDto, capability, grant, pieceDto, type Bundle, type Capability, type Grant, type Piece } from "./bundle.js";

const id = z.number().int();
const language = z
  .string()
  .regex(/^[a-z]{2,3}$/)
  .optional();

export const STATUSES = ["generating", "draft", "failed", "installed", "removed", "discarded"] as const;
/** Where a prototype came from: suggested from the person's ideas, asked for, a template someone shared, or a new version. */
export const ORIGINS = ["suggested", "asked", "template", "revision"] as const;

export const summaryDto = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string(),
  status: z.enum(STATUSES),
  /** `bundle`: made of data only; `code`: has a generated app in a sandbox. */
  tier: z.enum(["bundle", "code"]),
  origin: z.enum(ORIGINS),
  /** For a draft that would replace an installed one (a new version). */
  replacesId: z.number().nullable(),
  /** Why the last sketch failed, in plain words, when it did. */
  error: z.string().nullable(),
  createdAt: z.string(),
  installedAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
});
export type PrototypeSummary = z.infer<typeof summaryDto>;

export const prototypeDto = summaryDto.extend({
  bundle: bundleDto.nullable(),
  /** The ideas it was sketched from (the person's own words), or what they asked for. */
  ideas: z.array(z.string()),
  /** Installed: each collection piece's list, by piece key. */
  lists: z.record(z.string(), z.number()),
  /** Installed: what its code may do, as granted. */
  grants: z.array(grant),
  /** Installed code is pinned by this SHA-256: anything else never runs. */
  codeHash: z.string().nullable(),
  /** Days it was used on, since installed. */
  usedDays: z.number(),
  /** Its share request, if any. */
  share: z.object({ id: z.number(), status: z.enum(["pending", "published", "graduated", "declined", "withdrawn"]), note: z.string().nullable() }).nullable(),
});
export type Prototype = z.infer<typeof prototypeDto>;

export const reminderDto = z.object({
  id: z.number(),
  prototypeId: z.number(),
  title: z.string(),
  text: z.string(),
  weekdays: z.array(z.number()),
  time: z.string(),
  timeZone: z.string(),
  /** Its latest time has come and it hasn't been marked done since. */
  due: z.boolean(),
  /** The latest time it was due, or null when it hasn't been yet. */
  dueAt: z.string().nullable(),
});
export type Reminder = z.infer<typeof reminderDto>;

export const settingsDto = z.object({
  /** The app's model: what sketches use unless the person brings their own. */
  appModel: z.object({ name: z.string(), kind: z.enum(["local", "cloud"]) }).nullable(),
  /** The person's own OpenAI-compatible provider (their key is kept in their vault and never shown again). */
  own: z.object({ baseUrl: z.string(), model: z.string(), hasKey: z.boolean() }).nullable(),
  /** What the own provider is used for: code only (tier 2 needs a strong model), or every sketch and question. */
  ownFor: z.enum(["code", "everything"]),
  /** Tokens a month the own provider may use; null for no limit. */
  monthlyTokens: z.number().nullable(),
  usage: z.object({ month: z.string(), tokens: z.number(), ownTokens: z.number() }),
});
export type PrototypeSettings = z.infer<typeof settingsDto>;

const shareStatus = z.enum(["pending", "published", "graduated", "declined", "withdrawn"]);
export const shareDto = z.object({
  id: z.number(),
  prototypeId: z.number(),
  title: z.string(),
  description: z.string(),
  status: shareStatus,
  tier: z.enum(["bundle", "code"]),
  /** What's shared: the description, never the data. */
  bundle: bundleDto,
  /** The idea text, if the person chose to include it. */
  idea: z.string().nullable(),
  /** The author, if they chose to be named. */
  creditUserId: z.number().nullable(),
  codeHash: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
});
export type Share = z.infer<typeof shareDto>;

export const templateDto = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string(),
  tier: z.enum(["bundle", "code"]),
  bundle: bundleDto,
  codeHash: z.string().nullable(),
  creditUserId: z.number().nullable(),
  createdAt: z.string(),
});
export type Template = z.infer<typeof templateDto>;

export const activityDto = z.object({ op: z.string(), outcome: z.enum(["ok", "denied", "error"]), at: z.string() });

/** Props of `SketchButton`: turn some text (an idea) into a prototype sketch. */
export interface SketchButtonProps {
  text: string;
  /** The capture entries it's from, so the same ideas aren't suggested again. */
  ideaIds?: readonly number[];
  label?: string;
}
/** Props of `DueReminders`: prototypes' reminders whose time has come, with "done". */
export interface DueRemindersProps {
  title?: string;
}

/**
 * Prototypes: small features the AI builds for one person. Their ideas (capture) and habits (attune) say what
 * they're missing; a model sketches a **bundle** of what modules already store as data (a list with fields, a quick
 * add, a chart, a prompt, a note, a reminder, a pin), checked against `bundleDto`, which the person previews on sample
 * data and installs as one unit, and undoes as one (attune lists it). When composing isn't enough, a sketch can have
 * **code**: it runs in a sandboxed frame with no network and reaches their data only through what they granted
 * (named lists, their AI model, its own notes), each call made as them with a session policy the host checks too.
 * Code is pinned by hash; a new version is a new sketch. A prototype that's proved itself may be **shared**: the
 * description, never the data, goes to the app's owner, who publishes it as a template or graduates it to a real
 * module (a brief for a coding agent; the only way code reaches the trusted app is a reviewed PR). People may bring
 * their own model and key, kept in their vault, with a monthly budget.
 *
 * Everything acts on the caller's own data, except `reviews`, `decideShare`, `brief` and `removeTemplate`, which are
 * the owner's: apps grant `prototypes:*` to everyone but those.
 */
export const prototypesContract = defineContract({
  id: "prototypes",
  version: 1,
  queries: {
    /** The caller's prototypes, newest first (discarded ones left out). */
    list: { input: z.object({}), output: z.array(summaryDto) },
    get: { input: z.object({ id }), output: prototypeDto },
    /** An app piece's code: a draft's for its preview, an installed one's only if it still has the pinned hash. */
    code: { input: z.object({ id }), output: z.object({ html: z.string(), hash: z.string() }) },
    /** What the person keeps on a prototype's page: note texts and the last answers to its prompts, by piece key. */
    data: { input: z.object({ id }), output: z.record(z.string(), z.string()) },
    /** The caller's reminders (from installed prototypes), and whether each is due. */
    reminders: { input: z.object({}), output: z.array(reminderDto) },
    /** What a prototype's code did lately (operation, outcome, when; never contents). */
    activity: { input: z.object({ id }), output: z.array(activityDto) },
    settings: { input: z.object({}), output: settingsDto },
    /** The caller's share requests. */
    shares: { input: z.object({}), output: z.array(shareDto), vault: false },
    /** Published templates, for anyone to install with their own grants. */
    templates: { input: z.object({}), output: z.array(templateDto), vault: false },
    /** The owner's: share requests waiting for a decision. */
    reviews: { input: z.object({}), output: z.array(shareDto), vault: false },
    /** The owner's: a brief for a coding agent to make a shared prototype a real module (AGENTS.md's rules). */
    brief: { input: z.object({ shareId: id }), output: z.object({ name: z.string(), markdown: z.string() }), vault: false },
    /** For dashboards, as the caller: sketches made, installed, undone; how many need code. */
    metrics: metricsQuery,
    measure: measureQuery,
    /** For attune (a suggestion source): sketches from the person's ideas, "share this?", "remove this?". */
    suggestions: suggestionsQuery,
    /**
     * The model a purpose would use for me now, without asking it anything: a cloud one sends what goes along off the
     * machine, so the page shows what that is first, with a tick box for each idea and list.
     */
    modelOf: {
      input: z.object({ purpose: z.enum(["bundle", "code", "ask"]), prototypeId: id.optional() }),
      output: z.object({ name: z.string(), kind: z.enum(["local", "cloud"]), own: z.boolean() }).nullable(),
    },
  },
  commands: {
    /** Sketch a prototype from some text (an idea, a wish) or capture entries; the model works in the background. */
    sketch: {
      input: z.object({
        text: z.string().trim().max(4000).optional(),
        ideaIds: z.array(id).max(50).optional(),
        language,
        /** Only these of my lists (by name) go along to the model; absent, all. */
        lists: z.array(z.string().max(100)).max(100).optional(),
        /** I saw what goes along to a model off this machine and said yes. Without it, a cloud model chosen for me isn't used. */
        cloud: z.boolean().optional(),
      }),
      output: summaryDto,
    },
    /** A tier 2 version with code: in place for a draft, a new draft (a revision) for an installed one. */
    buildCode: {
      input: z.object({
        id,
        language,
        /** Only these lists (by name) go along; absent, all. */
        lists: z.array(z.string().max(100)).max(100).optional(),
        /** False: the ideas it came from stay here. */
        ideas: z.boolean().optional(),
        /** I saw what goes along to a model off this machine and said yes. Without it, a cloud model chosen for me isn't used. */
        cloud: z.boolean().optional(),
      }),
      output: summaryDto,
    },
    /** Install a draft as one unit, granting what its code asks for. A revision replaces the one it's for. */
    install: { input: z.object({ id, timeZone: z.string().max(60) }), output: summaryDto },
    /** Remove it as one unit. Lists with entries stay (the person's data) unless `keepData` is false. */
    uninstall: { input: z.object({ id, keepData: z.boolean().optional() }), output: summaryDto },
    discard: { input: z.object({ id }), output: summaryDto },
    /** Take back one thing its code may do. */
    revoke: { input: z.object({ id, grant }), output: prototypeDto },
    /** The person opened it (once a day counts), for "still in use" and "unused". */
    touch: { input: z.object({ id }), output: z.object({ ok: z.literal(true) }), vault: false },
    /** A note piece's text. */
    saveNote: { input: z.object({ id, key: z.string().max(30), text: z.string().max(20_000) }), output: z.object({ ok: z.literal(true) }) },
    /** Ask a prompt piece now (with its list's entries, if it names one); the answer is kept on the page. */
    ask: { input: z.object({ id, key: z.string().max(30), language }), output: z.object({ text: z.string(), model: z.string() }) },
    /** A call from a prototype's code (`window.app`), checked against its grants and made as the person with its session. */
    bridge: {
      input: z.object({ id, op: z.enum(Object.keys(BRIDGE_OPS) as [keyof typeof BRIDGE_OPS]), input: z.record(z.string(), z.unknown()), language }),
      output: z.object({ value: z.unknown() }),
    },
    doneReminder: { input: z.object({ id }), output: reminderDto },
    saveSettings: {
      input: z.object({
        own: z
          .object({
            /** `https://…` (the API root: `/v1/chat/completions` is added). */
            baseUrl: z.string().trim().max(300),
            model: z.string().trim().min(1).max(100),
            /** Leave out to keep the key already saved. */
            apiKey: z.string().max(400).optional(),
          })
          .nullable()
          .optional(),
        ownFor: z.enum(["code", "everything"]).optional(),
        monthlyTokens: z.number().int().min(0).nullable().optional(),
      }),
      output: settingsDto,
    },
    /** Offer it to the app's owner: the description (pieces, code), and the idea text and the author's name only if chosen. */
    share: { input: z.object({ id, includeIdea: z.boolean(), credit: z.boolean() }), output: shareDto },
    withdrawShare: { input: z.object({ id }), output: shareDto, vault: false },
    /** The owner's: publish it as a template, graduate it (a brief for a module), or decline. */
    decideShare: {
      input: z.object({ id, decision: z.enum(["publish", "graduate", "decline"]), note: z.string().max(1000).optional() }),
      output: shareDto,
      vault: false,
    },
    /** A draft from a template, to preview and install with the caller's own grants. */
    installTemplate: { input: z.object({ id }), output: summaryDto },
    /** The owner's: take a template out of the library (installed copies stay). */
    removeTemplate: { input: z.object({ id }), output: z.object({ removed: z.boolean() }), vault: false },
    applySuggestion: applySuggestionCommand,
    revertSuggestion: revertSuggestionCommand,
  },
  pages: {
    list: { path: "/prototypes", params: z.object({}) },
    detail: { path: "/prototypes/:id", params: z.object({ id: z.coerce.number() }) },
    share: { path: "/prototypes/:id/share", params: z.object({ id: z.coerce.number() }) },
    settings: { path: "/prototypes/settings", params: z.object({}) },
    reviews: { path: "/prototypes/reviews", params: z.object({}), action: "prototypes:reviews" },
  },
  components: {
    SketchButton: component<SketchButtonProps>(),
    DueReminders: component<DueRemindersProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["list", "get", "data", "reminders", "activity", "settings", "shares", "code"] },
    /** A share request was decided, or a template published or removed: the library and reviews refresh for everyone. */
    library: { payload: z.object({}), live: "org", invalidates: ["templates", "reviews", "shares"] },
  },
});
