import { component, defineContract } from "@hakeee/module-host";
import { lookupItem } from "@hakeee/module-kit/records";
import { z } from "zod";

export const searchResult = lookupItem.extend({
  /** The module whose `lookup` found it. */
  source: z.string(),
});
export type SearchResult = z.infer<typeof searchResult>;

/** Props of the command palette, usually in the app's header. */
export interface CommandPaletteProps {
  /** Where a record opens (`client:4` → `/clients/4`); records without a page are listed but not opened. */
  hrefOf?: (ref: string) => string | null | undefined;
  /** The button's text; default "Search…". */
  label?: string;
}

/**
 * Search across the app: the records of every module with a `lookup` query
 * (`@hakeee/module-kit/records`) the app lists, asked as the caller so nobody
 * finds what they can't see, and, in the palette, the app's pages. Nothing is
 * stored.
 */
export const searchContract = defineContract({
  id: "search",
  version: 1,
  queries: {
    /** Records whose names match, best first: names starting with the words before names containing them. */
    search: {
      input: z.object({
        query: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(50).optional(),
        language: z
          .string()
          .regex(/^[a-z]{2,3}$/)
          .optional(),
      }),
      output: z.array(searchResult),
      vault: false,
    },
  },
  components: {
    /** A search button and the Ctrl+K palette: pages and records, opened with Enter. */
    CommandPalette: component<CommandPaletteProps>(),
  },
});
