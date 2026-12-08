import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { z } from "zod";

const ref = z.string().regex(/^[a-z][\w-]*:[^\s:]+$/i);
const language = z.string().regex(/^[a-z]{2,3}$/);

export const accessDto = z.object({
  /** Links sent, newest first: when, by whom, until when, whether used. */
  links: z.array(
    z.object({
      id: z.number(),
      sentTo: z.string(),
      createdBy: z.number().nullable(),
      createdAt: z.string(),
      expiresAt: z.string(),
      usedAt: z.string().nullable(),
    }),
  ),
  /** Sessions the client has open (signed in from a link, not signed out or revoked). */
  sessions: z.array(z.object({ id: z.number(), createdAt: z.string(), lastSeenAt: z.string(), expiresAt: z.string() })),
});
export type Access = z.infer<typeof accessDto>;

/** Props of the staff panel on a client's page: send a portal link, see and end their sessions. */
export interface PortalAccessProps {
  /** The client, `type:id` (`client:4`). */
  subject: string;
  /** A heading over the panel; none by default. */
  title?: string;
}

/**
 * A portal for the app's clients. Clients aren't users: they're the app's
 * records (`client:4`), with an email address the app knows. Staff (or a
 * rule) send a magic link to that address; it works once, for a few
 * minutes, and opens a client session that reaches only the portal's public
 * routes, never the staff API. The portal shows what the modules decide a
 * client may see of what's about them (notes written for them, emails sent
 * to them, files shared with them: `@hakeee/module-kit/portal`) and the
 * app's own sections.
 */
export const portalContract = defineContract({
  id: "portal",
  version: 1,
  queries: {
    /** A client's portal links and sessions, for staff who may see the client. */
    access: { input: z.object({ subject: ref }), output: accessDto, vault: false },
    automation: automationQuery,
  },
  commands: {
    /** Emails the client a link to the portal, to the address the app has for them. */
    invite: {
      input: z.object({ subject: ref, language: language.optional() }),
      output: z.object({ sentTo: z.string(), expiresAt: z.string() }),
      vault: false,
    },
    /** Ends the client's sessions and voids their unused links. */
    revoke: { input: z.object({ subject: ref }), output: z.object({ sessions: z.number(), links: z.number() }), vault: false },
    automate: automateCommand,
  },
  components: {
    /** On a client's page: send a portal link, see their sessions, end them. From `@hakeee/module-portal/web`. */
    PortalAccess: component<PortalAccessProps>(),
  },
  events: {
    changed: { payload: z.object({ subject: z.string() }), live: true, invalidates: ["access"] },
    /** A link was sent. */
    invited: z.object({ orgId: z.number(), subject: z.string(), linkId: z.number(), by: z.number().nullable(), at: z.number() }),
    /** A client opened the portal from a link. */
    entered: z.object({ orgId: z.number(), subject: z.string(), sessionId: z.number(), at: z.number() }),
  },
});
