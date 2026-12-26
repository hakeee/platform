import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { portalQuery } from "@hakeee/module-kit/portal";
import { z } from "zod";

export const messageStatus = z.enum(["queued", "sent", "failed", "held"]);
export type MessageStatus = z.infer<typeof messageStatus>;
const language = z.string().regex(/^[a-z]{2,3}$/);
const ref = z.string().max(120);

export const templateDto = z.object({
  key: z.string(),
  label: z.string(),
  language: z.string(),
  subject: z.string(),
  body: z.string(),
  placeholders: z.array(z.string()),
  /** Changed by someone in this org (false = the app's built-in text). */
  custom: z.boolean(),
});
export type MessageTemplate = z.infer<typeof templateDto>;

export const messageDto = z.object({
  id: z.number(),
  to: z.string(),
  toName: z.string().nullable(),
  subject: z.string(),
  /** With secret values masked. */
  text: z.string(),
  language: z.string(),
  template: z.string(),
  /** What it's about, e.g. `booking:12` or `invoice:3`. */
  ref: z.string().nullable(),
  /** Who it's about, e.g. `client:4` (for the person's email history and GDPR). */
  about: z.string().nullable(),
  /** held = not sent because no mail server is configured (send it later). */
  status: messageStatus,
  attempts: z.number(),
  error: z.string().nullable(),
  createdBy: z.number().nullable(),
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  attachments: z.array(z.string()),
});
export type Message = z.infer<typeof messageDto>;

/** Props of the email history a record's page shows (a client's emails). */
export interface MessageHistoryProps {
  /** Emails about this person, e.g. `client:4`. */
  about?: string;
  /** Emails about this record, e.g. `booking:12`. */
  ref?: string;
  /** The heading; default "Emails". */
  title?: string;
  /** At most this many, newest first. Default 50. */
  limit?: number;
}

const attachment = z.object({ filename: z.string().min(1).max(120), contentType: z.string().max(100), base64: z.string().max(14_000_000) });

/**
 * Email as an outbox: every email is a stored, rendered message sent in the
 * background with retries, so a slow or broken mail server never fails the
 * request that caused it. Without a mail server nothing is lost: messages wait
 * as `held`. Templates are plain text with `{placeholders}`, registered by the
 * app per language; each org can override them. Modules send through `send`.
 */
/** What message events say (never the text, which may hold secrets). */
export const messageFacts = z.object({
  orgId: z.number(),
  messageId: z.number(),
  to: z.string(),
  subject: z.string(),
  template: z.string(),
  ref: z.string().nullable(),
  about: z.string().nullable(),
  attempts: z.number(),
});

export const messagingContract = defineContract({
  id: "messaging",
  version: 2,
  /**
   * Rewording templates (they carry invite and password links, so whoever words them can send those elsewhere) and seeing every
   * email of the org. The module checks it itself; the operations' own actions alone aren't enough.
   */
  actions: ["manage"],
  queries: {
    status: { input: z.object({}), output: z.object({ configured: z.boolean(), from: z.string().nullable() }), vault: false },
    /**
     * Newest first, in the caller's org: all of them with `messaging:manage`. Without it, the emails the caller caused, and those
     * about a person or record they name (`about`, `ref`), never account emails and notifications to others.
     */
    messages: {
      input: z.object({ about: ref.optional(), ref: ref.optional(), status: messageStatus.optional(), limit: z.number().int().min(1).max(500).optional() }),
      output: z.array(messageDto),
      vault: false,
    },
    templates: { input: z.object({}), output: z.array(templateDto), vault: false },
    /** For AI conversations (`createAiServer({ context: [messagingContract] })`): the latest emails about each of `refs` (subjects and status, never the text). */
    context: contextQuery,
    /** For the client portal (`createPortalServer({ sources: [messagingContract] })`): emails sent to the client's own address about them. */
    portal: portalQuery,
    /** For rules (`createRulesServer({ automation: [messagingContract] })`): emails sent or given up on, and sending a template. */
    automation: automationQuery,
  },
  commands: {
    /** Renders a template and queues the email, as the caller. */
    send: {
      input: z.object({
        to: z.email(),
        toName: z.string().max(200).optional(),
        template: z.string().max(60),
        language,
        vars: z.record(z.string(), z.string()),
        /** Vars nobody may read back (an invite link): masked on the email page, wiped once sent. */
        secretVars: z.array(z.string()).optional(),
        about: ref.nullable().optional(),
        ref: ref.optional(),
        attachments: z.array(attachment).max(5).optional(),
      }),
      output: z.object({ id: z.number(), status: messageStatus }),
      vault: false,
      serverOnly: true,
    },
    /** Ties earlier emails about `ref` (a booking request) to the person they turned out to be. */
    link: { input: z.object({ ref, about: ref }), output: z.object({ linked: z.number() }), vault: false, serverOnly: true },
    /** Needs `messaging:manage`, as does `resetTemplate`. */
    saveTemplate: {
      input: z.object({ key: z.string().max(60), language, subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(10_000) }),
      output: templateDto,
      vault: false,
    },
    resetTemplate: { input: z.object({ key: z.string().max(60), language }), output: templateDto, vault: false },
    /** A held or failed message the caller may see, again now. */
    retry: { input: z.object({ id: z.number() }), output: messageDto, vault: false },
    /** Sends what's due now (the background timer does this too). */
    deliver: { input: z.object({}), output: z.object({ sent: z.number(), failed: z.number() }), vault: false, serverOnly: true },
    /** Rules' actions: send an email from a template. */
    automate: automateCommand,
  },
  pages: {
    /** The org's emails, newest first: status, errors, retry. From `@hakeee/module-messaging/web`. */
    outbox: { path: "/messages", params: z.object({}) },
    /** The org's wording of each template per language, and back to the built-in text. */
    templates: { path: "/messages/templates", params: z.object({}) },
  },
  components: {
    /** The emails about one person or record. */
    MessageHistory: component<MessageHistoryProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["messages", "templates"] },
    /** An email went out. */
    sent: messageFacts,
    /** An email couldn't be sent and won't be retried any more. */
    failed: messageFacts.extend({ error: z.string() }),
  },
});
