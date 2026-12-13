import { component, defineContract, slot } from "@hakeee/module-host";
import { z } from "zod";

const kindName = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/)
  .max(40);
/** The device's id for an entry, so sending it twice keeps one. */
const clientId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const entryDto = z.object({
  id: z.number(),
  /** One of the app's kinds (`createCaptureServer({ kinds })`). */
  kind: z.string(),
  text: z.string(),
  status: z.enum(["open", "done"]),
  /** When it was written, on the device (it may have arrived much later). */
  capturedAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Entry = z.infer<typeof entryDto>;

export const kindDto = z.object({ key: z.string(), label: z.string() });

/** What a device seals (`capture.entry` context) for `drop`. */
export const sealedEntry = z.object({
  text: z.string().trim().min(1).max(20_000),
  kind: kindName.optional(),
  capturedAt: z.string(),
});
export type SealedEntry = z.infer<typeof sealedEntry>;
/** The context entries are sealed under. */
export const SEAL_CONTEXT = "capture.entry";

/** Props of `CaptureBox`: one text field that saves even offline or locked. */
export interface CaptureBoxProps {
  /** Which of the app's kinds to offer, in order; the first is preselected. Default all. */
  kinds?: readonly string[];
  placeholder?: string;
  /** Focus the field on mount, for a page that is mostly this box. */
  autoFocus?: boolean;
  /** The field's height in lines. Default 3. */
  rows?: number;
  /** Called after an entry is saved on the device (it's sent and opened later, as soon as it can be). */
  onCaptured?: () => void;
}
/** Props of `CaptureInbox`: the person's entries. */
export interface CaptureInboxProps {
  /** Only this kind. */
  kind?: string;
}

/**
 * A thought inbox that works offline and locked. The device seals each entry to the person's vault
 * (`@hakeee/vault-service/seal`, to the capture scope's public key) before keeping it, so it's unreadable on the
 * device, in transit and on the server until the person unlocks; `drop` accepts sealed entries without the vault,
 * `settle` opens them. The app's kinds say what an entry is (an idea, a feeling, a task); `captured` tells the
 * app's modules about each opened entry, which read it with `get` (events carry no text). A module that takes a
 * kind (a journal) stores the entry and then `remove`s it here; a device resending it later is still skipped.
 * Sealing needs WebCrypto, so a page served without HTTPS sends with `write`, and the server seals on arrival.
 */
export const captureContract = defineContract({
  id: "capture",
  version: 1,
  queries: {
    /** The caller's sealing key, for devices to seal entries with; null until they unlock once (`settle` publishes it). */
    sealKey: { input: z.object({}), output: z.object({ publicKey: z.string().nullable() }), vault: false },
    /** How many sealed entries wait for the caller to unlock. */
    pending: { input: z.object({}), output: z.object({ waiting: z.number() }), vault: false },
    /** The app's kinds, in a language. */
    kinds: { input: z.object({ language: z.string().optional() }), output: z.array(kindDto), vault: false },
    /** The caller's entries, newest first. */
    list: {
      input: z.object({ status: z.enum(["open", "done"]).optional(), kind: kindName.optional(), limit: z.number().int().min(1).max(500).optional() }),
      output: z.array(entryDto),
    },
    /** Entries by id (the caller's own), for modules reacting to `captured`. */
    get: { input: z.object({ ids: z.array(z.number()).max(200) }), output: z.array(entryDto) },
  },
  commands: {
    /** Sealed entries from a device; works locked. Ones already received (same `id`) are skipped. */
    drop: {
      input: z.object({
        /** `sealed`: base64 of `seal(publicKey, "capture.entry", JSON of a SealedEntry)`; when it was written is inside. */
        entries: z.array(z.object({ id: clientId, sealed: z.string().max(40_000) })).max(50),
      }),
      output: z.object({ accepted: z.number(), waiting: z.number() }),
      vault: false,
    },
    /**
     * One entry from a page that can't seal (served without HTTPS, so the browser has no WebCrypto): the server
     * seals it on arrival to the caller's key and keeps it like a dropped one, so it's never stored readable. It
     * crossed the network in the clear, like everything else on such a page, and nothing waits on the device.
     * Needs the key published (one unlock); works locked. Same `id` twice is kept once.
     */
    write: {
      input: z.object({ id: clientId, entry: sealedEntry }),
      output: z.object({ accepted: z.number(), waiting: z.number() }),
      vault: false,
    },
    /** Opens the caller's sealed entries into their inbox, and publishes their sealing key. */
    settle: { input: z.object({}), output: z.object({ opened: z.number(), failed: z.number(), publicKey: z.string() }) },
    /** Change an entry's text or kind, or mark it done (or open again). */
    update: {
      input: z.object({ id: z.number(), text: sealedEntry.shape.text.optional(), kind: kindName.optional(), status: z.enum(["open", "done"]).optional() }),
      output: entryDto,
    },
    remove: { input: z.object({ id: z.number() }), output: z.object({ removed: z.boolean() }), vault: false },
  },
  pages: {
    inbox: { path: "/capture", params: z.object({}) },
  },
  slots: {
    /** Actions on an entry in the inbox, from other modules (explore an idea with AI, make it a task). */
    "entry.actions": slot<{ entry: Entry }>(),
  },
  components: {
    CaptureBox: component<CaptureBoxProps>(),
    CaptureInbox: component<CaptureInboxProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["list", "get", "pending"] },
    /** An entry was opened into the inbox. Read it with `get`. */
    captured: z.object({ orgId: z.number(), entryId: z.number(), kind: z.string(), capturedAt: z.string() }),
  },
});
