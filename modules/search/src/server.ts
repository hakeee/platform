import type { AnyContract } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { fold, type LookupInput, type LookupItem } from "@hakeee/module-kit/records";
import { searchContract, type SearchResult } from "./contract.js";

export interface SearchOptions {
  /** Modules (and the app's own contracts) with a `lookup` query whose records can be found. */
  lookup: readonly AnyContract[];
  /** How long one module may take before it's left out, in ms. Default 3000. */
  timeoutMs?: number;
}

type LookupClient = { queries: { lookup(call: Caller, input: LookupInput): Promise<LookupItem[]> } };

/** How well a label matches: 0 starts with the query, 1 a word starts with it, 2 contains it, 3 otherwise (the module's own match). */
export function rank(label: string, query: string): number {
  const l = fold(label);
  const q = fold(query.trim());
  if (l.startsWith(q)) return 0;
  if (l.split(/[\s\-_.,/]+/).some((w) => w.startsWith(q))) return 1;
  return l.includes(q) ? 2 : 3;
}

export function createSearchServer(options: SearchOptions) {
  const sources = [...new Set(options.lookup)];
  for (const c of sources) if (!("lookup" in ((c as { queries?: object }).queries ?? {}))) throw new Error(`search source "${c.id}" has no lookup query`);
  const timeoutMs = options.timeoutMs ?? 3000;
  return defineServerModule({
    contract: searchContract,
    requires: sources as unknown as readonly [],
    implement: (ctx) => ({
      queries: {
        search: async (call, { query, limit = 20, language = "en" }) => {
          const per = Math.min(50, Math.max(5, limit));
          const lists = await Promise.all(
            sources.map((c) => {
              const asked = (ctx.use as unknown as (c: AnyContract) => LookupClient)(c).queries.lookup(call, { query, language, limit: per });
              // A module that fails or is slow is left out: the rest still answer.
              const late = new Promise<LookupItem[]>((resolve) => setTimeout(() => resolve([]), timeoutMs).unref?.());
              return Promise.race([asked.catch(() => []), late]).then((items) => items.map((i): SearchResult => ({ ...i, source: c.id })));
            }),
          );
          return lists
            .flat()
            .map((r, i) => ({ r, i, score: rank(r.label, query) }))
            .sort((a, b) => a.score - b.score || a.i - b.i)
            .slice(0, limit)
            .map(({ r }) => r);
        },
      },
    }),
  });
}
