import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { answers, formField, formFields } from "@hakeee/module-kit/forms";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { measureQuery, metricsQuery } from "@hakeee/module-kit/metrics";
import { portalFormsQuery, portalQuery, portalSubmitCommand } from "@hakeee/module-kit/portal";
import { lookupQuery } from "@hakeee/module-kit/records";
import { z } from "zod";

/** A record another module owns, `type:id` (`client:4`). */
export const ref = z
  .string()
  .regex(/^[a-z][a-z0-9-]*:[^\s:]+$/)
  .max(120);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const formDto = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string(),
  fields: z.array(formField),
  /** Goes up when the fields change; each submission keeps the fields it was filled in with. */
  version: z.number(),
  /** Whether staff may ask clients to fill it in, in the portal. */
  portal: z.boolean(),
  archived: z.boolean(),
  submissions: z.number(),
  updatedAt: z.string(),
});
export type Form = z.infer<typeof formDto>;

export const submissionDto = z.object({
  id: z.number(),
  formId: z.number(),
  formName: z.string(),
  formVersion: z.number(),
  /** The fields as they were when it was filled in. */
  fields: z.array(formField),
  about: z.string().nullable(),
  answers,
  /** Filled in by staff, or by the client in the portal. */
  via: z.enum(["staff", "portal"]),
  submittedBy: z.number().nullable(),
  /** The name typed into the form's signature field, if it has one. */
  signedBy: z.string().nullable(),
  /** SHA-256 over the form, its fields, the record, the answers and the time: `verify` recomputes it. */
  hash: z.string(),
  createdAt: z.string(),
});
export type Submission = z.infer<typeof submissionDto>;

export const requestDto = z.object({
  id: z.number(),
  formId: z.number(),
  formName: z.string(),
  about: z.string(),
  due: z.string().nullable(),
  status: z.enum(["open", "done", "cancelled"]),
  requestedBy: z.number().nullable(),
  submissionId: z.number().nullable(),
  createdAt: z.string(),
});
export type FormRequest = z.infer<typeof requestDto>;

/** Props of the forms on another module's record page. */
export interface RecordFormsProps {
  /** The record, `type:id` (`client:4`): forms filled in about it, and new ones. */
  about: string;
  /** Offer "ask the client" (the portal) for forms that allow it. Default true. */
  request?: boolean;
  /** Heading; default "Forms". */
  title?: string;
}

/** What form events say, for rules. */
export const submissionFacts = z.object({
  orgId: z.number(),
  submissionId: z.number(),
  ref: z.string(),
  formId: z.number(),
  form: z.string(),
  about: z.string().nullable(),
  via: z.enum(["staff", "portal"]),
  submittedBy: z.number().nullable(),
  signedBy: z.string().nullable(),
  /** The answers as text, one "label: answer" per line. */
  summary: z.string(),
  at: z.number(),
});

/**
 * Forms people build themselves: an intake questionnaire, a consent or a
 * waiver, feedback. Staff fill them in about a record (`client:4`), or ask
 * the client to, and the client does in the portal. A form with a signature
 * field is signed by typing one's full name; every submission keeps the
 * fields it was filled in with and a hash over all of it, so changing the
 * form later changes nothing already filled in, and changing a stored
 * submission shows. `forms:manage` builds forms; `forms:manageAll` removes
 * submissions.
 */
export const formsContract = defineContract({
  id: "forms",
  version: 1,
  actions: ["manage", "manageAll"],
  queries: {
    forms: { input: z.object({ includeArchived: z.boolean().optional() }), output: z.array(formDto), vault: false },
    form: { input: z.object({ id: z.number() }), output: formDto, vault: false },
    /** Submissions of a form, or about a record (only records the caller may see), newest first. */
    submissions: {
      input: z.object({ formId: z.number().optional(), about: ref.optional(), limit: z.number().int().min(1).max(500).optional() }),
      output: z.array(submissionDto),
      vault: false,
    },
    /** Whether a submission is as it was filled in. */
    verify: { input: z.object({ id: z.number() }), output: z.object({ valid: z.boolean() }), vault: false },
    /** Forms the clients were asked to fill in about a record. */
    requests: { input: z.object({ about: ref }), output: z.array(requestDto), vault: false },
    lookup: lookupQuery,
    /** For AI conversations: what was filled in about a record (`client:4`), or a submission. */
    context: contextQuery,
    /** For the portal: what the client filled in or signed. */
    portal: portalQuery,
    /** For the portal: forms the client was asked to fill in. */
    portalForms: portalFormsQuery,
    /** For dashboards: submissions by day; requests still open. */
    metrics: metricsQuery,
    measure: measureQuery,
    automation: automationQuery,
  },
  commands: {
    saveForm: {
      input: z.object({
        id: z.number().optional(),
        name: z.string().trim().min(1).max(200),
        description: z.string().max(5000).optional(),
        fields: formFields.optional(),
        portal: z.boolean().optional(),
        archived: z.boolean().optional(),
      }),
      output: formDto,
      vault: false,
    },
    /** Staff fill a form in, about a record or not. 400 with `problems` when answers don't pass. */
    submit: { input: z.object({ formId: z.number(), about: ref.optional(), answers }), output: submissionDto, vault: false },
    /** Asks the client (`about`, a portal subject) to fill a form in, in the portal. */
    request: { input: z.object({ formId: z.number(), about: ref, due: isoDate.optional() }), output: requestDto, vault: false },
    cancelRequest: { input: z.object({ id: z.number() }), output: requestDto, vault: false },
    removeSubmission: { input: z.object({ id: z.number() }), output: z.object({ removed: z.boolean() }), vault: false },
    /** The portal: the client's answers to a form they were asked for. */
    portalSubmit: portalSubmitCommand,
    automate: automateCommand,
  },
  pages: {
    /** The org's forms; managers create and build them. */
    forms: { path: "/forms", params: z.object({}) },
    /** One form: its submissions, filling it in, and (for managers) its fields. */
    form: { path: "/forms/:id", params: z.object({ id: z.coerce.number().int().positive() }) },
  },
  components: {
    /** Forms about a record: what was filled in, fill one in, ask the client to. */
    RecordForms: component<RecordFormsProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["forms", "form", "submissions", "requests"] },
    /** A form was filled in, by staff or by the client in the portal. */
    submitted: submissionFacts,
    /** A client was asked to fill a form in. */
    requested: z.object({ orgId: z.number(), requestId: z.number(), formId: z.number(), form: z.string(), about: z.string(), by: z.number(), at: z.number() }),
  },
});
