import { z } from "zod";
import { defineContract } from "../contract.js";

export const auditOutcome = z.enum(["ok", "failed", "blocked", "refused", "denied", "invalid", "not-found", "error"]);
export type AuditOutcome = z.infer<typeof auditOutcome>;

export const auditEventDto = z.object({
  id: z.number(),
  at: z.string(),
  /** The organization the call acted in (apps with orgs); null for install-wide events like logins. */
  orgId: z.number().nullable(),
  /** Who acted (for logins: the account, when it's known). */
  actorId: z.number().nullable(),
  /** `module:operation` for app operations, `login.password`, `vault.unlock`, ... for the door, `cli:...` for server commands. */
  action: z.string(),
  outcome: auditOutcome,
  /** The account acted on (an admin's reset, a role change), when there is one. */
  targetUserId: z.number().nullable(),
  /** Login attempts: the email typed. */
  email: z.string().nullable(),
  ip: z.string().nullable(),
  /** Ids and names from the request (`id=5 userId=3`), never its contents. */
  detail: z.string().nullable(),
});
export type AuditEvent = z.infer<typeof auditEventDto>;

/**
 * The security audit trail: logins and failed attempts, changes to how
 * people log in, and every change anyone makes through the app (who, what,
 * which record, from where, how it ended). Ids only, never the data itself.
 * Written by the server only (`createAudit`'s hooks and `record`); read by
 * whoever holds `audit:events`.
 */
export const auditContract = defineContract({
  id: "audit",
  version: 1,
  queries: {
    events: {
      input: z.object({
        /** Older than this event id (paging). */
        before: z.number().int().optional(),
        /** Acted by or on this account. */
        userId: z.number().int().optional(),
        /** Actions starting with this (`iam:`, `login`). */
        action: z.string().max(60).optional(),
        /** Only what didn't go through (failed, blocked, refused, denied, ...). */
        problems: z.boolean().optional(),
        /**
         * Apps with orgs: a call acting in an org sees that org's events; this asks for every org's and the
         * install-wide ones (logins), which needs the declared action `audit:allOrgs`.
         */
        allOrgs: z.boolean().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      }),
      output: z.array(auditEventDto),
      vault: false,
    },
  },
  actions: ["allOrgs"],
  pages: {
    log: { path: "/audit", params: z.object({}), action: "events" },
  },
});
