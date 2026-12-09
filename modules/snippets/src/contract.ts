import { component, defineContract } from "@hakeee/module-host";
import { z } from "zod";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { contextQuery, knowledgeQuery } from "@hakeee/module-kit/knowledge";
import { lookupQuery } from "@hakeee/module-kit/records";
import { blocksSchema } from "./blocks.js";

export { BLOCK_TYPES, blockSchema, type Block, type BlockType } from "./blocks.js";

/** Text in several languages (`{ cs: "…", en: "…" }`); which languages is the app's choice. */
export const translated = (max: number) =>
  z
    .record(z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/), z.string().max(max))
    .refine((t) => Object.values(t).some((v) => v.trim()), "needs text in at least one language");

/** Text per language that may still be empty (a new page's title). */
const languageText = (max: number) => z.record(z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/), z.string().max(max));

export const snippetDto = z.object({
  id: z.number(),
  /** In the shared library (every org sees it) rather than this org's. */
  shared: z.boolean(),
  /** The caller's private page: nobody else sees it. */
  private: z.boolean(),
  /** Kept for one division of the org (the app's `divisions`): only the people working in it see it, with its subpages. */
  divisionId: z.number().nullable(),
  /** The page it's under; null at the top. */
  parentId: z.number().nullable(),
  /** An emoji, or null. */
  icon: z.string().nullable(),
  title: z.record(z.string(), z.string()),
  /** The content as plain text per language: what the picker inserts, and what search reads. */
  body: z.record(z.string(), z.string()),
  /** The content as blocks per language. */
  content: z.record(z.string(), blocksSchema),
  /** Counts saves of the content: an editor sends the one it started from (`update`'s `base`) to merge with others' saves. */
  version: z.number(),
  tags: z.array(z.string()),
  sort: z.number(),
  archived: z.boolean(),
  /** A favourite of the caller (in this org). */
  favorite: z.boolean(),
  createdBy: z.number().nullable(),
  updatedBy: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Snippet = z.infer<typeof snippetDto>;

/** Props of the snippet picker another module's editor shows next to its text field. */
export interface SnippetPickerProps {
  /** Called with the snippet's text in the user's language (falling back to another language it has). */
  onInsert: (text: string, snippet: Snippet) => void;
  /** Only snippets with this tag, e.g. the topics of one kind of note. */
  tag?: string;
  /** The button's text; default "Insert snippet". */
  label?: string;
}

const fields = {
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  sort: z.number().int().optional(),
  icon: z.string().max(16).nullable().optional(),
  /** Blocks per language; the plain-text `body` follows from them. */
  content: z.record(z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/), blocksSchema).optional(),
};

/**
 * Notes and reusable texts, kept like Notion pages: pages inside pages, with
 * blocks (headings, lists, to-dos, toggles, callouts, code), links between
 * pages and backlinks, favourites and tags. Each org has its own library and
 * there's one shared by every org; pages move between them with their
 * subpages. Each person also has private pages in each org, which nobody
 * else sees (nor their search, AI answers or rules). Other modules' editors insert a page's text with `SnippetPicker`
 * (the topics of a lesson note, standard replies). Pages are archived, never
 * deleted, and whatever was written with one keeps its text.
 */
/** What page events say. */
export const pageFacts = z.object({
  orgId: z.number(),
  pageId: z.number(),
  /** `snippet:<id>`. */
  ref: z.string(),
  title: z.string(),
  tags: z.array(z.string()),
  shared: z.boolean(),
  by: z.number(),
  /** The day it happened (`YYYY-MM-DD`). */
  day: z.string(),
  at: z.number(),
});

export const snippetsContract = defineContract({
  id: "snippets",
  version: 2,
  /** Writing to the shared library (and moving snippets into or out of it). */
  actions: ["manageShared"],
  queries: {
    /** This org's snippets and the shared ones, in order. */
    list: {
      input: z.object({ includeArchived: z.boolean().optional(), tag: z.string().max(40).optional(), search: z.string().max(100).optional() }),
      output: z.array(snippetDto),
      vault: false,
    },
    /**
     * The sections of the pages the caller sees that best match a query (a
     * knowledge source for the ai module: `createAiServer({ knowledge: [snippetsContract] })`).
     */
    knowledge: knowledgeQuery,
    /** The others on a page now (seen in the last 30 s) and the block each is writing in. Kept in memory: one server process. */
    presence: {
      input: z.object({ pageId: z.number() }),
      output: z.array(z.object({ userId: z.number(), blockId: z.string().nullable() })),
      vault: false,
    },
    /** The divisions pages can be kept for (`createSnippetsServer({ divisions })`), in `language`; empty without them. */
    divisions: {
      input: z.object({ language: z.string() }),
      output: z.array(z.object({ id: z.number(), name: z.string(), mine: z.boolean() })),
      vault: false,
    },
    /** For AI conversations (`createAiServer({ context: [snippetsContract] })`): a page's text (`snippet:<id>`); with `query`, pages by title. */
    context: contextQuery,
    /** Pages by title, for pickers elsewhere and their labels. */
    lookup: lookupQuery,
    /** For rules (`createRulesServer({ automation: [snippetsContract] })`): pages created or changed, and creating a page. */
    automation: automationQuery,
  },
  commands: {
    /** A page; under `parentId` (in its library) if given. Text as `content` blocks or plain `body` (made into blocks). */
    create: {
      input: z.object({
        shared: z.boolean().optional(),
        /** Only the caller sees it (under a private page, it's private anyway). */
        private: z.boolean().optional(),
        /** Only this division sees it (under a page, it's that page's division). */
        divisionId: z.number().optional(),
        parentId: z.number().nullable().optional(),
        title: languageText(200).optional(),
        body: translated(10_000).optional(),
        ...fields,
      }),
      output: snippetDto,
      vault: false,
    },
    /**
     * Changes what's given; pages save as people type. With `content`, `base`
     * is the content (and its version) the edit started from: when someone
     * saved since, the two are merged block by block (`mergeContent`) instead
     * of the later save replacing the other.
     */
    update: {
      input: z.object({
        id: z.number(),
        title: languageText(200).optional(),
        body: translated(10_000).optional(),
        ...fields,
        base: z.object({ version: z.number(), content: z.record(z.string(), blocksSchema) }).optional(),
      }),
      output: snippetDto,
      vault: false,
    },
    /** Archives (or restores) the page with its subpages. */
    setArchived: { input: z.object({ id: z.number(), archived: z.boolean() }), output: snippetDto, vault: false },
    /** Into the shared library or back into this org's, with its subpages. Needs `snippets:manageShared`; private pages don't move. */
    move: { input: z.object({ id: z.number(), shared: z.boolean() }), output: snippetDto, vault: false },
    /**
     * Into the caller's private pages, or back to the org's, with its subpages.
     * Only pages (and subpages) the caller wrote go private.
     */
    setPrivate: { input: z.object({ id: z.number(), private: z.boolean() }), output: snippetDto, vault: false },
    /** Where the caller is on a page (the block they're writing in, or none), every few seconds while it's open; `away` when they leave. */
    here: { input: z.object({ pageId: z.number(), blockId: z.string().max(40).nullable(), away: z.boolean().optional() }), output: z.object({}), vault: false },
    /**
     * Keeps an org page, with its subpages, for one division (or for the
     * whole org again, `null`). Only for a division the caller works in. A
     * subpage kept apart from its page's division goes to the top.
     */
    setDivision: { input: z.object({ id: z.number(), divisionId: z.number().nullable() }), output: snippetDto, vault: false },
    /** Under another page (or the top, `null`) at a place among its siblings (0 = first). Not under itself or its own subpages. */
    place: { input: z.object({ id: z.number(), parentId: z.number().nullable(), index: z.number().int().min(0) }), output: snippetDto, vault: false },
    /** A copy next to it (without subpages). */
    duplicate: { input: z.object({ id: z.number() }), output: snippetDto, vault: false },
    setFavorite: { input: z.object({ id: z.number(), favorite: z.boolean() }), output: snippetDto, vault: false },
    /** Rules' actions: create a page. */
    automate: automateCommand,
  },
  pages: {
    /** The pages: a tree of the org's and the shared library, favourites, recent and archived. From `@hakeee/module-snippets/web`. */
    library: { path: "/snippets", params: z.object({}) },
    /** One page, edited in place. */
    page: { path: "/snippets/:id", params: z.object({ id: z.coerce.number().int().positive() }) },
  },
  components: {
    /** A searchable list of snippets that inserts the chosen one's text. */
    SnippetPicker: component<SnippetPickerProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["list"] },
    /** Who's on a page changed. */
    presence: { payload: z.object({ pageId: z.number() }), live: true, invalidates: ["presence"] },
    /** A page was created. */
    created: pageFacts,
    /** A page was saved (the editor saves as people type: `day` lets a rule run once a day per page). */
    updated: pageFacts,
  },
});
