import { component, defineContract } from "@hakeee/module-host";
import { automationQuery } from "@hakeee/module-kit/automation";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { formField } from "@hakeee/module-kit/forms";
import { lookupQuery } from "@hakeee/module-kit/records";
import { z } from "zod";

const slug = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, "lowercase letters, digits and dashes");
const translatedName = z.record(z.string().regex(/^[a-z]{2,3}$/), z.string().trim().max(100)).refine((t) => Object.values(t).some((v) => v), "needs a name");
/** App-defined fields on a membership (contract type, cost centre…): plain values only. */
const attributes = z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean(), z.null()]));
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The kinds a membership attribute can be: one value each (a date as `YYYY-MM-DD`, yes/no as true or false). */
export const ATTRIBUTE_KINDS = ["text", "number", "date", "choice", "yesNo"] as const;
/** One membership attribute the app declares (`createOrgsServer({ attributes })`), as a form field in the caller's language. */
export const attributeField = formField.extend({ kind: z.enum(ATTRIBUTE_KINDS) });
export type AttributeField = z.infer<typeof attributeField>;

export const divisionDto = z.object({
  id: z.number(),
  orgId: z.number(),
  name: z.record(z.string(), z.string()),
  color: z.string().nullable(),
  sort: z.number(),
  archived: z.boolean(),
});
export type Division = z.infer<typeof divisionDto>;

export const orgDto = z.object({
  id: z.number(),
  slug: z.string(),
  name: z.string(),
  /** Free classification, e.g. "company" or "division". */
  kind: z.string(),
  /** App-defined settings (seller details, time zone…). */
  settings: z.record(z.string(), z.unknown()),
  archived: z.boolean(),
  divisions: z.array(divisionDto),
  /** More than one active division: show division pickers and columns. One or none: hide them. */
  showDivisions: z.boolean(),
});
export type Org = z.infer<typeof orgDto>;

export const memberDto = z.object({
  id: z.number(),
  orgId: z.number(),
  userId: z.number(),
  attributes,
  /** Divisions the person works in; empty = the whole org. */
  divisionIds: z.array(z.number()),
  activeFrom: z.string().nullable(),
  activeTo: z.string().nullable(),
});
export type Member = z.infer<typeof memberDto>;

/** Props of the org switcher in an app's header. The app decides how the chosen org reaches the server (module-host's `orgs.resolve`). */
export interface OrgSwitcherProps {
  /** The org the app acts in now. */
  current: number | undefined;
  onSwitch: (orgId: number) => void;
}

/**
 * Organizations (e.g. the legal entities of a group), their divisions, and
 * who belongs to which. A person may belong to several orgs, and to several
 * divisions in each. Roles stay in IAM; a membership carries the app's own
 * fields (`attributes`, e.g. a contract type) and its dates.
 */
/** What membership events say. */
export const memberFacts = z.object({
  orgId: z.number(),
  /** The person: `user:<id>`. */
  userId: z.number(),
  divisionIds: z.array(z.number()),
  activeFrom: z.string().nullable(),
  activeTo: z.string().nullable(),
  /** The membership's attributes (`attributes.contract`), for conditions. */
  attributes,
  by: z.number(),
  at: z.number(),
});

export const orgsContract = defineContract({
  id: "orgs",
  version: 2,
  /**
   * Reading and changing orgs, their divisions and members. Checked by the module with the caller's roles in the org being
   * changed: held everywhere it means every org, held in one org only that one.
   */
  actions: ["manageAll"],
  queries: {
    /** The orgs the caller belongs to (all of them with `orgs:manageAll`), with their divisions and the caller's membership. */
    mine: {
      input: z.object({ includeArchived: z.boolean().optional() }),
      output: z.array(z.object({ org: orgDto, membership: memberDto.nullable() })),
      vault: false,
    },
    get: { input: z.object({ orgId: z.number() }), output: orgDto, vault: false },
    members: {
      input: z.object({ orgId: z.number(), divisionId: z.number().optional(), activeOn: isoDate.optional() }),
      output: z.array(memberDto),
      vault: false,
    },
    /** The membership attributes the app declares, as form fields in `language`: the org page edits members' values with them. */
    attributeFields: { input: z.object({ language: z.string() }), output: z.array(attributeField), vault: false },
    /** One person's membership in an org (null = none, or not active on the date). For other modules. */
    membership: {
      input: z.object({ orgId: z.number(), userId: z.number(), activeOn: isoDate.optional() }),
      output: memberDto.nullable(),
      vault: false,
      serverOnly: true,
    },
    /**
     * For AI conversations (`createAiServer({ context: [orgsContract] })`): a person's membership in the
     * caller's org (`user:<id>`: divisions, dates, attributes) or an org (`org:<id>`: kind, divisions,
     * members), as far as the caller may read them.
     */
    context: contextQuery,
    /** Organizations the caller belongs to (all for managers) by name, for pickers elsewhere and their labels. */
    lookup: lookupQuery,
    /** For rules (`createRulesServer({ automation: [orgsContract] })`): people joining and leaving an org. */
    automation: automationQuery,
  },
  commands: {
    create: {
      input: z.object({
        slug,
        name: z.string().trim().min(1).max(200),
        kind: z.string().max(40).optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
      }),
      output: orgDto,
      vault: false,
    },
    update: {
      input: z.object({
        orgId: z.number(),
        slug: slug.optional(),
        name: z.string().trim().min(1).max(200).optional(),
        kind: z.string().max(40).optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
        archived: z.boolean().optional(),
      }),
      output: orgDto,
      vault: false,
    },
    saveDivision: {
      input: z.object({
        orgId: z.number(),
        id: z.number().optional(),
        name: translatedName,
        color: z.string().max(40).nullable().optional(),
        sort: z.number().int().optional(),
        archived: z.boolean().optional(),
      }),
      output: divisionDto,
      vault: false,
    },
    saveMember: {
      input: z.object({
        orgId: z.number(),
        userId: z.number(),
        /** All of them (the stored ones are replaced). Declared ones are checked against their kind; others are kept as given. */
        attributes: attributes.optional(),
        divisionIds: z.array(z.number()).optional(),
        activeFrom: isoDate.nullable().optional(),
        activeTo: isoDate.nullable().optional(),
      }),
      output: memberDto,
      vault: false,
    },
    removeMember: { input: z.object({ orgId: z.number(), userId: z.number() }), output: z.object({ removed: z.boolean() }), vault: false },
  },
  pages: {
    /** The caller's orgs (every org for `orgs:manageAll`); new orgs. From `@hakeee/module-orgs/web`. */
    list: { path: "/orgs", params: z.object({}) },
    /** One org: name and address, divisions, members with their divisions and dates. */
    detail: { path: "/orgs/:orgId", params: z.object({ orgId: z.coerce.number().int().positive() }) },
  },
  components: {
    /** A picker of the caller's orgs; shows nothing for people in only one. */
    OrgSwitcher: component<OrgSwitcherProps>(),
  },
  events: {
    changed: { payload: z.object({ orgId: z.number() }), live: true, invalidates: ["mine", "get", "members"] },
    /** Someone became a member of an org. */
    memberAdded: memberFacts,
    /** A membership was removed. */
    memberRemoved: memberFacts,
  },
});
