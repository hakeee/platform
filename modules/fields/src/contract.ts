import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationQuery } from "@hakeee/module-kit/automation";
import { answers, formField, formFields } from "@hakeee/module-kit/forms";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { z } from "zod";

/** A record another module owns, `type:id` (`client:4`). */
export const ref = z
  .string()
  .regex(/^[a-z][a-z0-9-]*:[^\s:]+$/)
  .max(120);
const recordType = z.string().regex(/^[a-z][a-z0-9-]*$/);

/** The kinds custom fields can be: the form kinds that hold a value. */
export const CUSTOM_KINDS = ["text", "longText", "number", "date", "choice", "multiChoice", "yesNo"] as const;

export const definitionDto = z.object({
  /** The record type (`client`). */
  type: z.string(),
  /** Its name in the caller's language ("Client"). */
  label: z.string(),
  fields: z.array(formField),
});
export type Definition = z.infer<typeof definitionDto>;

export const valuesDto = z.object({
  ref: z.string(),
  fields: z.array(formField),
  values: answers,
  updatedAt: z.string().nullable(),
  updatedBy: z.number().nullable(),
});
export type Values = z.infer<typeof valuesDto>;

/** Props of a record's custom fields, on its page. */
export interface CustomFieldsProps {
  /** The record, `type:id`; its type must be one the app offers. */
  target: string;
  /** Heading; default "Details". */
  title?: string;
}

/**
 * Custom fields: each org adds its own fields to the kinds of record the app
 * offers (`createFieldsServer({ types: { client: … } })`), as form fields
 * (text, number, date, choices, yes/no), and fills them in per record. The
 * app's access rule for the type decides who reads and writes a record's
 * values; `fields:manage` defines the fields. Removing a field hides its
 * values; adding it back with the same key shows them again.
 */
export const fieldsContract = defineContract({
  id: "fields",
  version: 1,
  actions: ["manage"],
  queries: {
    /** The org's fields for each record type the app offers (or one). */
    definitions: { input: z.object({ type: recordType.optional(), language: z.string().max(5).optional() }), output: z.array(definitionDto), vault: false },
    /** One record's fields and values. */
    values: { input: z.object({ ref }), output: valuesDto, vault: false },
    /** Records of a type whose field has a value (a filter: "level is Advanced"), at most 500. */
    find: {
      input: z.object({ type: recordType, key: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) }),
      output: z.array(z.string()),
      vault: false,
    },
    /** For AI conversations: a record's custom fields as facts. */
    context: contextQuery,
    /** For rules: a record's fields changed; set a field. */
    automation: automationQuery,
  },
  commands: {
    saveDefinitions: {
      input: z.object({
        type: recordType,
        fields: formFields.refine(
          (fs) => fs.every((f) => (CUSTOM_KINDS as readonly string[]).includes(f.kind)),
          "custom fields hold values: no signatures or text to read",
        ),
      }),
      output: definitionDto,
      vault: false,
    },
    /** Sets some of a record's values (the others stay); `null` clears one. 400 when a value doesn't fit its field. */
    setValues: {
      input: z.object({
        ref,
        values: z.record(z.string(), z.union([z.string().max(20_000), z.number(), z.boolean(), z.array(z.string().max(100)).max(50), z.null()])),
      }),
      output: valuesDto,
      vault: false,
    },
    automate: automateCommand,
  },
  pages: {
    /** Defining the org's fields per record type (for `fields:manage`). */
    settings: { path: "/fields", params: z.object({}) },
  },
  components: {
    /** A record's custom fields: shown, and edited in place. */
    CustomFields: component<CustomFieldsProps>(),
  },
  events: {
    changed: { payload: z.object({ ref: z.string() }), live: true, invalidates: ["definitions", "values", "find"] },
    /** A record's values changed: which fields, and their values now. */
    updated: z.object({
      orgId: z.number(),
      ref: z.string(),
      type: z.string(),
      changed: z.array(z.string()),
      values: z.record(z.string(), z.unknown()),
      by: z.number(),
      at: z.number(),
    }),
  },
});
