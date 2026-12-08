/**
 * Portal sources: a module with something to show the app's clients in the
 * portal (`@hakeee/module-portal`) declares two server-only queries, and
 * the portal finds them (`createPortalServer({ sources: [contracts] })`),
 * the way the ai module finds context sources.
 *
 * ```ts
 * queries: { portal: portalQuery, portalFile: portalFileQuery }   // portalFile only with files to download
 * queries: { portalForms: portalFormsQuery }, commands: { portalSubmit: portalSubmitCommand }   // forms for the client to fill in
 * ```
 *
 * Clients aren't users: the portal calls these as the org's automation
 * account, with the client's record (`subject`, `client:4`). Each module
 * decides what a client may see of what's about them, and returns nothing
 * else: notes written for the client, emails sent to them, files shared
 * with them. Server-only, so nobody calls them over the network.
 */
import { z } from "zod";
import { answers, formField } from "./forms.js";

const ref = z.string().regex(/^[a-z][\w-]*:[^\s:]+$/i);
const language = z.string().regex(/^[a-z]{2,3}$/);

export const portalInput = z.object({
  /** The client, `type:id`. */
  subject: ref,
  /** The client's address as the app knows it, so "emails sent to them" means sent to them, not to the office about them. */
  email: z.string().max(320).optional(),
  language,
});
export type PortalInput = z.infer<typeof portalInput>;

export const portalItem = z.object({
  /** Unique within the source (the file's id for `portalFile`). */
  id: z.string(),
  /** Groups items under a heading ("Notes", "Emails"); the source's own key. */
  section: z.string(),
  sectionLabel: z.string(),
  title: z.string(),
  /** Plain text, shown as it is (no HTML). */
  body: z.string().optional(),
  /** When it was written or sent (ISO). */
  date: z.string().optional(),
  /** A file to download, through the source's `portalFile` query. */
  file: z.object({ name: z.string(), mimeType: z.string(), size: z.number() }).optional(),
});
export type PortalItem = z.infer<typeof portalItem>;

/** The `portal` query: what the client may see, newest first. */
export const portalQuery = { input: portalInput, output: z.array(portalItem), vault: false as const, serverOnly: true as const };

export const portalFileInput = z.object({ subject: ref, id: z.string() });
export type PortalFileInput = z.infer<typeof portalFileInput>;
/** The `portalFile` query: one file of the client's (`id` from an item with `file`), or a 404 when it isn't theirs to see. */
export const portalFileQuery = {
  input: portalFileInput,
  output: z.object({ name: z.string(), mimeType: z.string(), base64: z.string() }),
  vault: false as const,
  serverOnly: true as const,
};

// --- forms the client fills in --------------------------------------------------------

/** A form waiting for the client: what the staff asked them to fill in (and sign). */
export const portalForm = z.object({
  /** Unique within the source; the client sends it back with the answers. */
  id: z.string(),
  title: z.string(),
  description: z.string().optional(),
  fields: z.array(formField),
  /** When the staff would like it back (ISO date), if they said. */
  due: z.string().optional(),
});
export type PortalForm = z.infer<typeof portalForm>;

/** The `portalForms` query: forms waiting for the client, oldest first. */
export const portalFormsQuery = { input: portalInput, output: z.array(portalForm), vault: false as const, serverOnly: true as const };

export const portalSubmitInput = z.object({ subject: ref, id: z.string(), answers, language });
export type PortalSubmitInput = z.infer<typeof portalSubmitInput>;
/**
 * The `portalSubmit` command: the client's answers to one of their forms. Throws 404 when it isn't
 * theirs or is already done, 400 with the problems (`checkAnswers`) when an answer doesn't pass.
 */
export const portalSubmitCommand = {
  input: portalSubmitInput,
  output: z.object({ ok: z.literal(true) }),
  vault: false as const,
  serverOnly: true as const,
};
