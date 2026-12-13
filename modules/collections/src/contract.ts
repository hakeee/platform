import { component, defineContract } from "@hakeee/module-host";
import { answers, formFields } from "@hakeee/module-kit/forms";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { measureQuery, metricsQuery } from "@hakeee/module-kit/metrics";
import { lookupQuery } from "@hakeee/module-kit/records";
import { z } from "zod";

const name = z.string().trim().min(1).max(100);

export const collectionDto = z.object({
  id: z.number(),
  name: z.string(),
  /** What each entry holds: form fields as data (`@hakeee/module-kit/forms`). */
  fields: formFields,
  entries: z.number(),
  lastAddedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Collection = z.infer<typeof collectionDto>;

export const entryDto = z.object({
  id: z.number(),
  collectionId: z.number(),
  /** Answers by field key; fields removed since keep their answers here but aren't shown. */
  values: answers,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CollectionEntry = z.infer<typeof entryDto>;

/** Props of `QuickAdd`: one collection's form, to add an entry from anywhere (a home page, a pinned card). */
export interface QuickAddProps {
  collectionId: number;
  /** Called after an entry is added. */
  onAdded?: () => void;
}

/**
 * Each person's own collections: lists whose fields are defined as data (a climbing log: date, route, grade;
 * books to read), made by the person or by something on their behalf (a prototype, later). Entries are
 * encrypted with the owner's vault and nobody else sees a collection, administrators included. Definitions
 * (name and fields) are plain, so search, dashboards and the assistant can name them while locked; the
 * assistant gets a collection's shape and size, not its entries (context sources run without the vault).
 */
export const collectionsContract = defineContract({
  id: "collections",
  version: 1,
  /**
   * A collection, for grants scoped to one (`collections:collection/7`): something acting for the person (a
   * prototype's session) may be allowed one list and not the others. The owner's own calls are unaffected.
   */
  resources: { collection: { description: "One person's list." } },
  queries: {
    /** The caller's collections. */
    list: { input: z.object({}), output: z.array(collectionDto), vault: false },
    get: { input: z.object({ id: z.number() }), output: collectionDto, vault: false, resource: "collection" },
    /** A collection's entries, newest first. */
    entries: {
      input: z.object({ collectionId: z.number(), limit: z.number().int().min(1).max(1000).optional() }),
      output: z.array(entryDto),
      resource: "collection",
    },
    /** Names for links (`<EntityLink>`), the caller's own only. */
    labels: {
      input: z.object({ ids: z.array(z.number()).max(500) }),
      output: z.array(z.object({ id: z.number(), label: z.string().nullable() })),
      vault: false,
    },
    /** For search (`createSearchServer({ sources })`) and pickers: the caller's collections by name. */
    lookup: lookupQuery,
    /** For the assistant: a collection's fields and size (entries are encrypted, so never their contents). */
    context: contextQuery,
    /** For dashboards, as the caller: entries added, in all collections and per collection. */
    metrics: metricsQuery,
    measure: measureQuery,
  },
  commands: {
    create: { input: z.object({ name, fields: formFields }), output: collectionDto, vault: false },
    /** Rename, or change the fields (answers to removed fields are kept, hidden). */
    update: {
      input: z.object({ id: z.number(), name: name.optional(), fields: formFields.optional() }),
      output: collectionDto,
      vault: false,
      resource: "collection",
    },
    /** The collection and its entries. */
    remove: { input: z.object({ id: z.number() }), output: z.object({ removed: z.number() }), vault: false, resource: "collection" },
    /** A new entry, checked against the fields. */
    add: { input: z.object({ collectionId: z.number(), values: answers }), output: entryDto, resource: "collection" },
    edit: { input: z.object({ id: z.number(), values: answers }), output: entryDto, resource: "collection" },
    removeEntry: { input: z.object({ id: z.number() }), output: z.object({ removed: z.boolean() }), vault: false, resource: "collection" },
  },
  pages: {
    list: { path: "/collections", params: z.object({}) },
    detail: { path: "/collections/:id", params: z.object({ id: z.coerce.number() }) },
  },
  entities: { collection: { page: "detail", labels: "labels" } },
  components: {
    QuickAdd: component<QuickAddProps>(),
  },
  events: {
    changed: { payload: z.object({}), live: true, invalidates: ["list", "get", "entries", "labels"] },
  },
});
