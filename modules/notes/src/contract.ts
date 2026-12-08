import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { portalQuery } from "@hakeee/module-kit/portal";
import { z } from "zod";

/** A record another module owns, as `type:id` (`client:4`, `entry:88`, `session:12:2026-11-30`). */
export const target = z
  .string()
  .regex(/^[a-z][a-z0-9-]*:.+$/)
  .max(120);

export const VISIBILITIES = ["private", "staff", "client"] as const;
export const visibility = z.enum(VISIBILITIES);
export const noteStatus = z.enum(["draft", "final"]);

export const noteDto = z.object({
  id: z.number(),
  target: z.string(),
  authorId: z.number().nullable(),
  /** private = only the author can read it (encrypted with their vault); staff = colleagues who can see the target; client = also meant for the client. */
  visibility,
  status: noteStatus,
  /** Client notes: whether the client sees who wrote it. */
  authorShown: z.boolean(),
  /** Null for a private note when it's locked or not yours. */
  text: z.string().nullable(),
  snippetIds: z.array(z.number()),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** When it was sent to the client (by the app), if ever. */
  sentAt: z.string().nullable(),
});
export type Note = z.infer<typeof noteDto>;

export const targetSummary = z.object({
  target: z.string(),
  drafts: z.number(),
  final: z.number(),
  /** Final client notes not yet sent. */
  unsent: z.number(),
  sent: z.number(),
});
export type TargetSummary = z.infer<typeof targetSummary>;

/** Props of the notes panel another module's page shows for one of its records. */
export interface NotesPanelProps {
  /** The record, as `type:id` (`client:4`). The app's access rule for the type decides who sees and writes. */
  target: string;
  /** Which kinds of note can be written here, in this order; the first is preselected. Default: staff, private. */
  visibilities?: readonly Visibility[];
  /** Heading; default the module's "Notes". */
  title?: string;
}
export type Visibility = (typeof VISIBILITIES)[number];

const text = z.string().trim().min(1).max(20_000);

/**
 * Notes attached to records other modules own. The app says who may read or
 * write notes on each kind of record; the notes module never reads other
 * modules' tables. Private notes are encrypted with the author's vault and
 * readable by nobody else, root included; they never turn into shared ones.
 */
/** What note events say: never a private note (those don't announce themselves). */
export const noteFacts = z.object({
  orgId: z.number(),
  noteId: z.number(),
  /** The record it's on (`client:4`). */
  target: z.string(),
  /** The kind of record (`client`), for conditions. */
  targetType: z.string(),
  visibility: z.enum(["staff", "client"]),
  status: noteStatus,
  authorId: z.number(),
  text: z.string(),
  at: z.number(),
});

export const notesContract = defineContract({
  id: "notes",
  version: 2,
  /** Changing and removing other people's shared notes. */
  actions: ["manageAll"],
  queries: {
    /** Notes on a target the caller may see. Private notes appear only to their author, with `text: null` (use `privateTexts`). */
    list: { input: z.object({ target }), output: z.array(noteDto), vault: false },
    /** The caller's own private notes, decrypted. */
    privateTexts: { input: z.object({ ids: z.array(z.number()).max(500) }), output: z.array(z.object({ id: z.number(), text: z.string() })) },
    /**
     * For AI conversations about a record (`createAiServer({ context: [notesContract] })`): the latest shared
     * notes on each of `refs` the caller may read, newest first. Private notes are never included.
     */
    context: contextQuery,
    /** For the client portal (`createPortalServer({ sources: [notesContract] })`): final notes written for the client. */
    portal: portalQuery,
    /** Counts per target, for badges like "note missing / draft / sent". Counts only what the caller may see. */
    summaries: { input: z.object({ targets: z.array(target).max(500) }), output: z.array(targetSummary), vault: false },
    /** For rules (`createRulesServer({ automation: [notesContract] })`): shared notes added or finished, and adding a note. */
    automation: automationQuery,
  },
  commands: {
    add: {
      input: z.object({
        target,
        visibility: z.enum(["staff", "client"]),
        status: noteStatus.optional(),
        text,
        authorShown: z.boolean().optional(),
        snippetIds: z.array(z.number()).max(50).optional(),
      }),
      output: noteDto,
      vault: false,
    },
    addPrivate: { input: z.object({ target, text }), output: noteDto },
    /** Text, status and settings of a shared note. Private notes change their text with `setPrivateText`. */
    update: {
      input: z.object({
        id: z.number(),
        text: text.optional(),
        status: noteStatus.optional(),
        visibility: z.enum(["staff", "client"]).optional(),
        authorShown: z.boolean().optional(),
        snippetIds: z.array(z.number()).max(50).optional(),
      }),
      output: noteDto,
      vault: false,
    },
    setPrivateText: { input: z.object({ id: z.number(), text }), output: noteDto },
    remove: { input: z.object({ id: z.number() }), output: z.object({ removed: z.boolean() }), vault: false },
    /** Records that the app sent a final client note (e.g. by email). */
    markSent: { input: z.object({ id: z.number() }), output: noteDto, vault: false, serverOnly: true },
    /** Rules' actions: add a note to a record. */
    automate: automateCommand,
  },
  components: {
    /** Notes on one record: list, write (staff, private, client), edit, finish drafts, remove. From `@hakeee/module-notes/web`. */
    NotesPanel: component<NotesPanelProps>(),
  },
  events: {
    changed: { payload: z.object({ target: z.string() }), live: true, invalidates: ["list", "summaries"] },
    /** A shared note was written (private notes never say so). */
    added: noteFacts,
    /** A shared note became final: added as final, or a draft finished. */
    finalized: noteFacts,
  },
});
