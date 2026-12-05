/**
 * Knowledge and context sources for AI. Knowledge sources: modules whose records an AI may draw on (a team's pages,
 * later maybe files or past notes). A source's contract has a `knowledge`
 * query of this shape; the ai module takes such contracts as options and
 * asks each one, as the caller, so the AI only ever sees what the person
 * could open themselves.
 *
 * ```ts
 * queries: { knowledge: knowledgeQuery }               // in the source's contract
 * createAiServer({ knowledge: [snippetsContract], … }) // in the app
 * ```
 */
import { z } from "zod";

export const knowledgeInput = z.object({
  /** What to look for: a question, or a draft's facts and instruction. */
  query: z.string().max(2000),
  /** The language wanted; sources fall back to others they have. */
  language: z.string().regex(/^[a-z]{2,3}$/),
  limit: z.number().int().min(1).max(20).optional(),
  /** Only records with one of these tags (when the source has tags). */
  tags: z.array(z.string().max(40)).max(20).optional(),
  /** Only these records (`snippet:12`), e.g. pages someone picked. */
  refs: z.array(z.string().max(80)).max(50).optional(),
});
export type KnowledgeInput = z.infer<typeof knowledgeInput>;

export const passage = z.object({
  /** The record, `type:id` (`snippet:12`). */
  ref: z.string(),
  /** The record's title, and the section's heading when it's a part of it. */
  title: z.string(),
  heading: z.string().nullable(),
  text: z.string(),
  score: z.number(),
  /** The source's page showing it, if it has one: web parts link there through the host's routes. */
  link: z
    .object({ module: z.string(), page: z.string(), params: z.record(z.string(), z.union([z.string(), z.number()])) })
    .nullable()
    .optional(),
});
export type Passage = z.infer<typeof passage>;

/** The `knowledge` query a source's contract declares. */
export const knowledgeQuery = { input: knowledgeInput, output: z.array(passage), vault: false as const };

// --- ranking ------------------------------------------------------------------------

/** Lowercase, no accents: "Přivolání" matches "privolani". */
export const fold = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");

/** Common words that say nothing about a topic (English and Czech, folded). */
const STOP = new Set(
  "and the for with you your are was not but all can has have had this that from they them their what when how who why our out its into about then than also just only more most some such very will would should could does did each other there here which while where after before over under again been being were "
    .concat(
      "jak pro pri nebo ale jen tak kdy kde kdo jsem jste jsou byl byla bylo bude budou ten tento tato toto tyto jeho jeji jejich nas vas pak take jeste uz pod nad pred mezi bez kdyz aby protoze ktery ktera ktere jako jsme",
    )
    .split(/\s+/),
);

/**
 * Words of a text, cut to their first five letters: a crude stem that lets
 * inflected forms meet (Czech "přivolání", "přivoláním"; English "recall",
 * "recalling"). Short words and common ones ("and", "jak") are dropped.
 */
export function terms(text: string): string[] {
  return (fold(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)).map((w) => w.slice(0, 5));
}

/**
 * The passages that best answer `query`, best first, by BM25 over the
 * passages given (titles and headings count twice). Passages sharing no word
 * with the query are left out, and so are weak ones (under a quarter of the
 * best score), so an AI isn't handed pages that only share a name.
 */
export function rankPassages<P extends { title: string; heading: string | null; text: string }>(
  query: string,
  passages: readonly P[],
  limit = 6,
): (P & { score: number })[] {
  const wanted = [...new Set(terms(query))];
  if (!wanted.length || !passages.length) return [];
  const docs = passages.map((p) => terms(`${p.title} ${p.title} ${p.heading ?? ""} ${p.heading ?? ""} ${p.text}`));
  const avg = docs.reduce((s, d) => s + d.length, 0) / docs.length || 1;
  const df = new Map(wanted.map((w) => [w, docs.filter((d) => d.includes(w)).length]));
  const k1 = 1.2;
  const b = 0.75;
  return passages
    .map((p, i) => {
      const doc = docs[i]!;
      let score = 0;
      for (const w of wanted) {
        const tf = doc.filter((x) => x === w).length;
        if (!tf) continue;
        const idf = Math.log(1 + (passages.length - df.get(w)! + 0.5) / (df.get(w)! + 0.5));
        score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * doc.length) / avg));
      }
      return { ...p, score: Math.round(score * 1000) / 1000 };
    })
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score)
    .filter((p, _, all) => p.score >= all[0]!.score / 4)
    .slice(0, limit);
}

// --- context ------------------------------------------------------------------------

/**
 * Context sources: modules (or the app) whose records a conversation can be
 * about: a client with their dog, the notes about them. A source's contract
 * has a `context` query of this shape; the ai module asks every source, as
 * the caller, for the records attached (`refs`), or for records matching
 * `query` when someone looks for one to attach. Sources return only refs of
 * their own types and only what the caller may see.
 *
 * ```ts
 * queries: { context: contextQuery }                  // in the source's contract
 * createAiServer({ context: [clientsContract, notesContract], … })
 * ```
 */
export const contextInput = z.object({
  /** The records wanted, `type:id`. */
  refs: z.array(z.string().max(80)).max(20).optional(),
  /** Or: records whose name matches, to pick from. */
  query: z.string().max(200).optional(),
  language: z.string().regex(/^[a-z]{2,3}$/),
  limit: z.number().int().min(1).max(20).optional(),
});
export type ContextInput = z.infer<typeof contextInput>;

export const contextItem = z.object({
  /** The record (`client:4`); notes about it can share the ref they're about. */
  ref: z.string(),
  /** What it is, for people and the model: "Client Anna Malá", "Notes about Anna Malá". */
  title: z.string(),
  /** Named facts (dog: "Rex", course: "Agility A"). */
  facts: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
  /** Longer text: recent notes, history. Keep it short; it goes to a model. */
  text: z.string(),
  link: passage.shape.link,
});
export type ContextItem = z.infer<typeof contextItem>;

/** The `context` query a context source's contract declares. */
export const contextQuery = { input: contextInput, output: z.array(contextItem), vault: false as const };
