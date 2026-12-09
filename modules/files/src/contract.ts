import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { portalFileQuery, portalQuery } from "@hakeee/module-kit/portal";
import { lookupQuery } from "@hakeee/module-kit/records";
import { z } from "zod";

export const ref = z
  .string()
  .regex(/^[a-z][a-z0-9-]*:.+$/)
  .max(120);

export const fileDto = z.object({
  id: z.number(),
  name: z.string(),
  mimeType: z.string(),
  size: z.number(),
  sha256: z.string(),
  uploadedBy: z.number().nullable(),
  createdAt: z.string(),
  /** Records the file is attached to (`task:12`, `client:4`). */
  links: z.array(z.string()),
  /** The records it's shared on: the client sees it in the portal (`@hakeee/module-portal`). */
  shared: z.array(z.string()),
  archived: z.boolean(),
});
export type FileInfo = z.infer<typeof fileDto>;

/** Props of the files panel another module's page shows for one of its records. */
export interface FilesPanelProps {
  /** The record, as `type:id` (`client:4`). The app's access rule for the type decides who sees and uploads. */
  target: string;
  /** Heading; default the module's "Files". */
  title?: string;
  /** Hint for the file picker (`accept`), e.g. `"image/*,application/pdf"`. The server's type list still decides. */
  accept?: string;
  /** Offer "Share with the client" on each file: for records with a portal (a client's page). */
  share?: boolean;
}

/**
 * Files people upload and attach to records. Bytes live on disk, stored by
 * their hash (never in SQLite), one directory per org; the database keeps the
 * metadata and the links. Reading a file needs access to one of the records it
 * is attached to (the app's rule), having uploaded it, or `files:manageAll`.
 * Download: `GET <module prefix>/files/download/:id`; upload (what the web
 * part uses): `POST <module prefix>/files/upload?ref=client:4&name=a.pdf` with
 * the bytes as the body and the file's type as `content-type`, written to disk
 * as they arrive; it answers the stored file (`fileDto`). Neither needs the vault.
 */
export const filesContract = defineContract({
  id: "files",
  version: 2,
  actions: ["manageAll"],
  queries: {
    /** Files attached to a record the caller may see. */
    list: { input: z.object({ ref, includeArchived: z.boolean().optional() }), output: z.array(fileDto), vault: false },
    get: { input: z.object({ id: z.number() }), output: fileDto, vault: false },
    /** The bytes, base64, for other modules (e.g. attaching a file to an email). */
    content: {
      input: z.object({ id: z.number() }),
      output: z.object({ name: z.string(), mimeType: z.string(), base64: z.string() }),
      vault: false,
      serverOnly: true,
    },
    usage: { input: z.object({}), output: z.object({ bytes: z.number(), files: z.number(), quota: z.number().nullable() }), vault: false },
    /** For AI conversations (`createAiServer({ context: [filesContract] })`): the files on each of `refs` the caller may see (names, types, dates; never the contents). */
    context: contextQuery,
    /** Files by name that the caller may read, for pickers elsewhere and their labels. */
    lookup: lookupQuery,
    /** For rules (`createRulesServer({ automation: [filesContract] })`): "a file is attached", and attaching a file to another record. */
    automation: automationQuery,
    /** For the client portal (`createPortalServer({ sources: [filesContract] })`): files shared on the client's record, and downloading them. */
    portal: portalQuery,
    portalFile: portalFileQuery,
  },
  commands: {
    /** Uploads (base64, for small files from other modules or scripts; browsers use the upload route) and attaches the file to `ref`. The same bytes uploaded twice are stored once. */
    upload: {
      input: z.object({ ref, name: z.string().trim().min(1).max(200), mimeType: z.string().max(100), base64: z.string() }),
      output: fileDto,
      vault: false,
    },
    link: { input: z.object({ id: z.number(), ref }), output: fileDto, vault: false },
    unlink: { input: z.object({ id: z.number(), ref }), output: fileDto, vault: false },
    setArchived: { input: z.object({ id: z.number(), archived: z.boolean() }), output: fileDto, vault: false },
    /** Shows the file to the client in the portal, on one record it's attached to (or stops). */
    setShared: { input: z.object({ id: z.number(), ref, shared: z.boolean() }), output: fileDto, vault: false },
    /** Rules' actions: attach a file to another record. */
    automate: automateCommand,
  },
  components: {
    /** Files on one record: upload (picker or drop), download, archive, remove from the record. From `@hakeee/module-files/web`. */
    FilesPanel: component<FilesPanelProps>(),
  },
  events: {
    changed: { payload: z.object({ ref: z.string() }), live: true, invalidates: ["list", "get", "usage"] },
    /** A file was attached to a record (for automation: "email the client when a document is added"). */
    attached: z.object({
      fileId: z.number(),
      ref: z.string(),
      /** The kind of record (`client`, `task`), for conditions. */
      refType: z.string(),
      orgId: z.number(),
      name: z.string(),
      mimeType: z.string(),
      size: z.number(),
      /** Who uploaded or attached it. */
      by: z.number(),
    }),
  },
});
