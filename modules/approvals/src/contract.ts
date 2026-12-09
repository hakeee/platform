import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { measureQuery, metricsQuery } from "@hakeee/module-kit/metrics";
import { lookupQuery } from "@hakeee/module-kit/records";
import { z } from "zod";

/** A record another module owns, `type:id` (`invoice:12`, `client:4`). */
export const ref = z
  .string()
  .regex(/^[a-z][a-z0-9-]*:[^\s:]+$/)
  .max(120);

export const STATUSES = ["pending", "approved", "rejected", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];

export const stepDto = z.object({
  userId: z.number(),
  decision: z.enum(["approved", "rejected"]).nullable(),
  comment: z.string(),
  decidedAt: z.string().nullable(),
});
export type Step = z.infer<typeof stepDto>;

export const requestDto = z.object({
  id: z.number(),
  kind: z.string().nullable(),
  /** The kind's name in the caller's language. */
  kindLabel: z.string().nullable(),
  about: z.string().nullable(),
  title: z.string(),
  details: z.string(),
  requestedBy: z.number(),
  /** `any`: the first decision decides; `all`: everyone approves, or one rejection rejects. */
  mode: z.enum(["any", "all"]),
  status: z.enum(STATUSES),
  steps: z.array(stepDto),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
  /** Whether the caller is asked and hasn't decided yet. */
  mine: z.boolean(),
});
export type Request = z.infer<typeof requestDto>;

export const kindDto = z.object({ value: z.string(), label: z.string() });

/** Props of a record's approvals, on its page. */
export interface RecordApprovalsProps {
  /** The record, `type:id`: its requests; new ones are about it. */
  about: string;
  /** Heading; default "Approvals". */
  title?: string;
  /** The kind new requests get (one of the app's `kinds`); default: the person picks. */
  kind?: string;
}

/** Props of the header badge (none yet). */
// biome-ignore lint: an empty props object
export interface ApprovalsBadgeProps {}

/**
 * Approvals: someone asks one or more people to approve something, about a
 * record of another module or not. `any` of them decides, or `all` must
 * approve (one rejection rejects). Each decision can carry a comment. The
 * requester and the people asked see a request; `approvals:manage` sees and
 * cancels every one in the org. What an approval does is the app's: rules
 * or the app's own handlers react to `approved` and `rejected`.
 */
export const approvalsContract = defineContract({
  id: "approvals",
  version: 1,
  actions: ["manage"],
  queries: {
    /** Requests the caller sees: to decide (asked, still pending), asked or decided by them, their own, or all (manage). */
    requests: {
      input: z.object({
        view: z.enum(["toDecide", "asked", "mine", "all"]).optional(),
        status: z.enum(STATUSES).optional(),
        about: ref.optional(),
        language: z.string().optional(),
      }),
      output: z.array(requestDto),
      vault: false,
    },
    request: { input: z.object({ id: z.number(), language: z.string().optional() }), output: requestDto, vault: false },
    /** How many requests wait for the caller's decision (for a badge). */
    waiting: { input: z.object({}), output: z.object({ count: z.number() }), vault: false },
    /** The app's kinds of request, in a language. */
    kinds: { input: z.object({ language: z.string().optional() }), output: z.array(kindDto), vault: false },
    lookup: lookupQuery,
    /** For AI conversations: the approvals about a record. */
    context: contextQuery,
    /** For dashboards: requests asked and approved by day; pending now. */
    metrics: metricsQuery,
    measure: measureQuery,
    automation: automationQuery,
  },
  commands: {
    /** Asks people to approve; they're told through the app's `notify`. */
    ask: {
      input: z.object({
        kind: z.string().max(40).optional(),
        about: ref.nullable().optional(),
        title: z.string().trim().min(1).max(200),
        details: z.string().max(5000).optional(),
        /** The people asked; default the kind's `approvers`. */
        approvers: z.array(z.number()).max(20).optional(),
        mode: z.enum(["any", "all"]).optional(),
      }),
      output: requestDto,
      vault: false,
    },
    /** The caller's decision on a pending request they're asked on. */
    decide: { input: z.object({ id: z.number(), approve: z.boolean(), comment: z.string().max(1000).optional() }), output: requestDto, vault: false },
    /** Withdraws a pending request: the requester, or approvals:manage. */
    cancel: { input: z.object({ id: z.number() }), output: requestDto, vault: false },
    automate: automateCommand,
  },
  pages: {
    /** What waits for the caller, their own requests, and (with manage) all. */
    approvals: { path: "/approvals", params: z.object({}) },
  },
  components: {
    /** A record's requests, deciding them, and asking for a new one. */
    RecordApprovals: component<RecordApprovalsProps>(),
    /** A small count of what waits for the caller's decision, linking to the page (for a header). */
    ApprovalsBadge: component<ApprovalsBadgeProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["requests", "request", "waiting", "lookup"] },
    requested: z.object({
      orgId: z.number(),
      requestId: z.number(),
      kind: z.string().nullable(),
      about: z.string().nullable(),
      title: z.string(),
      requestedBy: z.number(),
      approvers: z.array(z.number()),
      at: z.number(),
    }),
    /** Every decision, also those that don't settle the request yet. */
    decided: z.object({
      orgId: z.number(),
      requestId: z.number(),
      kind: z.string().nullable(),
      about: z.string().nullable(),
      title: z.string(),
      by: z.number(),
      approve: z.boolean(),
      comment: z.string(),
      at: z.number(),
    }),
    approved: z.object({
      orgId: z.number(),
      requestId: z.number(),
      kind: z.string().nullable(),
      about: z.string().nullable(),
      title: z.string(),
      requestedBy: z.number(),
      at: z.number(),
    }),
    rejected: z.object({
      orgId: z.number(),
      requestId: z.number(),
      kind: z.string().nullable(),
      about: z.string().nullable(),
      title: z.string(),
      requestedBy: z.number(),
      by: z.number(),
      comment: z.string(),
      at: z.number(),
    }),
  },
});
