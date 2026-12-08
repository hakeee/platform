/**
 * Record lookups: a module that owns records others can point at (projects,
 * tasks, pages, files) declares one `lookup` query, and every picker and
 * label in other modules goes through it: the rules editor's "which
 * project", the assistant's "attach a record", "project:4" shown as
 * "Spring course". It runs as the caller, so nobody is offered a record
 * they can't see.
 *
 * ```ts
 * queries: { lookup: lookupQuery }                    // in the module's contract
 * const records = defineRecords<Caller>({ project: { label: L("Project", "Projekt"), search, get } });
 * queries: { lookup: records.lookup }                 // in its server
 * ```
 *
 * Fields and params name the type they hold (`ref: "project"`): with kind
 * `ref` the value is the whole ref (`project:4`), otherwise the bare id (4).
 */
import { z } from "zod";
import { say, type Label } from "./automation.js";

/** A record's type: `project`, `client`. */
const recordType = z.string().regex(/^[a-z][\w-]*$/i);
const ref = z.string().regex(/^[a-z][\w-]*:[^\s:]+$/i);

export const lookupInput = z.object({
  /** Only records of this type. */
  type: recordType.optional(),
  /** Records whose name matches (empty: the first few, e.g. the latest). */
  query: z.string().max(200).optional(),
  /** Or: these records, for their labels. */
  refs: z.array(ref).max(100).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  language: z
    .string()
    .regex(/^[a-z]{2,3}$/)
    .optional(),
});
export type LookupInput = z.infer<typeof lookupInput>;

export const lookupItem = z.object({
  ref: z.string(),
  /** The type's name in the caller's language ("Project"). */
  typeLabel: z.string(),
  label: z.string(),
  /** A second line: a project's client, a task's project. */
  hint: z.string().optional(),
});
export type LookupItem = z.infer<typeof lookupItem>;

/** The `lookup` query a module with records declares. */
export const lookupQuery = { input: lookupInput, output: z.array(lookupItem), vault: false as const };

/** One record as a picker shows it. */
export interface RecordRow {
  id: string | number;
  label: string;
  hint?: string;
}

export interface RecordTypeSpec<C> {
  /** The type's name ("Project"). */
  label: Label;
  /** Records whose name matches `query` (all, newest or most used first, when it's empty), at most `limit`, that `call` may see. */
  search: (call: C, query: string, limit: number, language: string) => readonly RecordRow[] | Promise<readonly RecordRow[]>;
  /** These records, those `call` may see (others left out). */
  get: (call: C, ids: readonly string[], language: string) => readonly RecordRow[] | Promise<readonly RecordRow[]>;
}

/** Accent- and case-blind text matching for `search`: does `text` contain `query`? */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const matchesQuery = (text: string, query: string) => fold(text).includes(fold(query.trim()));

/** The `lookup` handler from the module's record types. */
export function defineRecords<C>(types: Readonly<Record<string, RecordTypeSpec<C>>>) {
  return {
    types: Object.keys(types),
    lookup: async (call: C, input: LookupInput): Promise<LookupItem[]> => {
      const lang = input.language ?? "en";
      const limit = input.limit ?? 10;
      const item = (type: string, spec: RecordTypeSpec<C>) => (r: RecordRow) => ({
        ref: `${type}:${r.id}`,
        typeLabel: say(spec.label, lang),
        label: r.label,
        ...(r.hint ? { hint: r.hint } : {}),
      });
      if (input.refs) {
        const byType = new Map<string, string[]>();
        for (const r of input.refs) {
          const i = r.indexOf(":");
          const type = r.slice(0, i);
          if (types[type] && (!input.type || input.type === type)) byType.set(type, [...(byType.get(type) ?? []), r.slice(i + 1)]);
        }
        const out: LookupItem[] = [];
        for (const [type, ids] of byType) out.push(...(await types[type]!.get(call, ids, lang)).map(item(type, types[type]!)));
        return out;
      }
      const chosen = Object.entries(types).filter(([type]) => !input.type || input.type === type);
      const out: LookupItem[] = [];
      for (const [type, spec] of chosen) out.push(...(await spec.search(call, input.query ?? "", limit, lang)).slice(0, limit).map(item(type, spec)));
      return out.slice(0, limit);
    },
  };
}
