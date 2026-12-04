import { component, defineContract } from "@hakeee/module-host";
import { z } from "zod";

/** Text in several languages (`{ cs: "…", en: "…" }`); which languages is the app's choice. */
export const translated = (max: number) =>
  z.record(z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/), z.string().max(max)).refine((t) => Object.values(t).some((v) => v.trim()), "needs text in at least one language");

export const snippetDto = z.object({
  id: z.number(),
  /** In the shared library (every org sees it) rather than this org's. */
  shared: z.boolean(),
  title: z.record(z.string(), z.string()),
  body: z.record(z.string(), z.string()),
  tags: z.array(z.string()),
  sort: z.number(),
  archived: z.boolean(),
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
  title: translated(200),
  body: translated(10_000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  sort: z.number().int().optional(),
};

/**
 * Reusable texts people insert while writing: the topics of a lesson note,
 * standard replies, checklist items. Each org has its own library, and there
 * is one shared by every org; snippets can move between them. Snippets are
 * archived, never deleted, and whatever was written with one keeps its text.
 */
export const snippetsContract = defineContract({
  id: "snippets",
  version: 1,
  /** Writing to the shared library (and moving snippets into or out of it). */
  actions: ["manageShared"],
  queries: {
    /** This org's snippets and the shared ones, in order. */
    list: {
      input: z.object({ includeArchived: z.boolean().optional(), tag: z.string().max(40).optional(), search: z.string().max(100).optional() }),
      output: z.array(snippetDto),
      vault: false,
    },
  },
  commands: {
    create: { input: z.object({ shared: z.boolean().optional(), ...fields }), output: snippetDto, vault: false },
    update: { input: z.object({ id: z.number(), ...fields }), output: snippetDto, vault: false },
    setArchived: { input: z.object({ id: z.number(), archived: z.boolean() }), output: snippetDto, vault: false },
    /** Into the shared library or back into this org's. Needs `snippets:manageShared`. */
    move: { input: z.object({ id: z.number(), shared: z.boolean() }), output: snippetDto, vault: false },
  },
  pages: {
    /** The org's library and the shared one: write, tag, archive, move. From `@hakeee/module-snippets/web`. */
    library: { path: "/snippets", params: z.object({}) },
  },
  components: {
    /** A searchable list of snippets that inserts the chosen one's text. */
    SnippetPicker: component<SnippetPickerProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["list"] },
  },
});
