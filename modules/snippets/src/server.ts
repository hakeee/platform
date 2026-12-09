import { OperationError, type Client } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, json, refOf, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { defineAutomation, type Label } from "@hakeee/module-kit/automation";
import { embeddingText, rankHybrid, rankPassages, type ContextItem } from "@hakeee/module-kit/knowledge";
import { defineRecords, matchesQuery } from "@hakeee/module-kit/records";
import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { blocksToText, mergeContent, textToBlocks, type Block } from "./blocks.js";
import { snippetsContract, type Snippet } from "./contract.js";
import * as schema from "./schema.js";

const { snippetsSnippet, snippetsFavorite, snippetsEmbedding } = schema;
type Row = typeof snippetsSnippet.$inferSelect;
type Text = Record<string, string>;
type Content = Record<string, Block[]>;

/** The page's blocks; pages saved before blocks existed are read from their text. */
const contentOf = (r: Pick<Row, "content" | "body">): Content =>
  r.content ? json<Content>(r.content, {}) : Object.fromEntries(Object.entries(json<Text>(r.body, {})).map(([lang, text]) => [lang, textToBlocks(text)]));

const L = (en: string, cs: string): Label => ({ en, cs });

/** A title in `language`, else any it has. */
const titleIn = (title: Text, language?: string) => (language && title[language]?.trim()) || Object.values(title).find((t) => t.trim()) || "";

const matches = (s: Snippet, search: string) => {
  const q = search.toLowerCase();
  return [...Object.values(s.title), ...Object.values(s.body), ...s.tags].some((t) => t.toLowerCase().includes(q));
};

/**
 * A page's sections in one language, for the knowledge search: split at
 * headings, each at most ~1500 characters (longer ones split between blocks).
 */
function sectionsOf(blocks: readonly Block[], titleOf: (id: number) => string | undefined): { heading: string | null; text: string }[] {
  const out: { heading: string | null; blocks: Block[] }[] = [{ heading: null, blocks: [] }];
  for (const b of blocks) {
    if (b.type.startsWith("heading")) out.push({ heading: b.text.trim(), blocks: [] });
    else if (out.at(-1)!.blocks.reduce((n, x) => n + x.text.length, 0) + b.text.length > 1500) out.push({ heading: out.at(-1)!.heading, blocks: [b] });
    else out.at(-1)!.blocks.push(b);
  }
  return out.map((s) => ({ heading: s.heading, text: blocksToText(s.blocks, titleOf) })).filter((s) => s.text.trim() || s.heading);
}

/** What makes vectors for search by meaning: `@hakeee/ai`'s `ollamaEmbedder` and the like fit. */
export interface SnippetsEmbedder {
  /** Names the vectors: those from another model are made again. */
  readonly model: string;
  embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]>;
}

export interface SnippetsOptions extends ModuleOptions {
  /**
   * Search pages by meaning as well as by words: each section's vector, made
   * once per text and model and kept, is compared with the question's, and
   * the two orders are merged (`rankHybrid`). Without it, or while the model
   * doesn't answer, the search is by words. Page text goes to the model:
   * prefer a local one.
   */
  embedder?: SnippetsEmbedder;
  /** How long a search waits for the model. Default 8 s. */
  embedTimeoutMs?: number;
  /** Sections embedded while a search waits; the rest are made right after. Default 32. */
  embedBatch?: number;
  /**
   * The org's divisions, for pages kept for one of them (module-orgs' divisions, say). Without it, every page of
   * the org is the whole org's.
   */
  divisions?: {
    /** The divisions in the caller's org, named in `language`. */
    list(call: Caller, language: string): Promise<readonly { id: number; name: string }[]> | readonly { id: number; name: string }[];
    /** The divisions the caller works in; null: the whole org (they see every division's pages). */
    mine(call: Caller): Promise<readonly number[] | null> | readonly number[] | null;
  };
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const toBlob = (v: readonly number[]) => Buffer.from(new Float32Array(v).buffer);
const fromBlob = (b: Buffer) => Array.from(new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4));

export function createSnippetsServer(options: SnippetsOptions = {}) {
  const { orgOf, now } = resolveOptions(options);
  const embedder = options.embedder;
  const embedBatch = options.embedBatch ?? 32;
  return defineServerModule({
    contract: snippetsContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select({ id: snippetsSnippet.id }).from(snippetsSnippet).where(eq(snippetsSnippet.createdBy, userId)).all().length;
          const favorites = db.select({ id: snippetsFavorite.id }).from(snippetsFavorite).where(eq(snippetsFavorite.userId, userId)).all().length;
          const privatePages = db
            .select()
            .from(snippetsSnippet)
            .where(eq(snippetsSnippet.ownerId, userId))
            .all()
            .map((r) => ({ title: json<Text>(r.title, {}), body: json<Text>(r.body, {}), updatedAt: iso(r.updatedAt) }));
          return n || favorites || privatePages.length ? { pagesWritten: n, favorites, ...(privatePages.length ? { privatePages } : {}) } : undefined;
        },
        // Pages are the organization's texts; only the links to the person go. Their private pages are theirs: they go.
        erase: (_call, userId) => {
          const own = db
            .select({ id: snippetsSnippet.id })
            .from(snippetsSnippet)
            .where(eq(snippetsSnippet.ownerId, userId))
            .all()
            .map((r) => r.id);
          const removed = own.length ? db.delete(snippetsSnippet).where(inArray(snippetsSnippet.id, own)).run().changes : 0;
          let anonymized = db.update(snippetsSnippet).set({ createdBy: null }).where(eq(snippetsSnippet.createdBy, userId)).run().changes;
          anonymized += db.update(snippetsSnippet).set({ updatedBy: null }).where(eq(snippetsSnippet.updatedBy, userId)).run().changes;
          anonymized += db.delete(snippetsFavorite).where(eq(snippetsFavorite.userId, userId)).run().changes;
          return { removed, anonymized };
        },
      });

      /** The divisions the caller works in, for division pages; null: the whole org (or no divisions in the app). */
      const scopeOf = async (call: Caller): Promise<readonly number[] | null> => (options.divisions ? await options.divisions.mine(call) : null);
      const inScope = (scope: readonly number[] | null, r: Pick<Row, "divisionId">) => r.divisionId === null || scope === null || scope.includes(r.divisionId);
      /** Every page the caller sees: their org's (those of their divisions), the shared library's, and their own private ones. */
      const visibleRows = async (call: Caller) => {
        const scope = await scopeOf(call);
        return db
          .select()
          .from(snippetsSnippet)
          .where(
            and(
              or(eq(snippetsSnippet.orgId, orgOf(call)), isNull(snippetsSnippet.orgId)),
              or(isNull(snippetsSnippet.ownerId), eq(snippetsSnippet.ownerId, call.userId)),
            ),
          )
          .all()
          .filter((r) => inScope(scope, r));
      };
      const favoritesOf = (call: Caller) =>
        new Set(
          db
            .select({ id: snippetsFavorite.snippetId })
            .from(snippetsFavorite)
            .where(and(eq(snippetsFavorite.orgId, orgOf(call)), eq(snippetsFavorite.userId, call.userId)))
            .all()
            .map((f) => f.id),
        );
      const toDto = (r: Row, favorites: Set<number>): Snippet => ({
        id: r.id,
        shared: r.orgId === null,
        private: r.ownerId !== null,
        divisionId: r.divisionId,
        parentId: r.parentId,
        icon: r.icon,
        title: json(r.title, {}),
        body: json(r.body, {}),
        content: contentOf(r),
        version: r.version,
        tags: json(r.tags, []),
        sort: r.sort,
        archived: r.archived,
        favorite: favorites.has(r.id),
        createdBy: r.createdBy,
        updatedBy: r.updatedBy,
        createdAt: iso(r.createdAt),
        updatedAt: iso(r.updatedAt),
      });
      const dtoOf = (call: Caller, id: number) => toDto(db.select().from(snippetsSnippet).where(eq(snippetsSnippet.id, id)).get()!, favoritesOf(call));

      /** A page the caller may see (their org's, of their divisions, or a shared one, or their own private one), or 404. */
      const visible = async (call: Caller, id: number) => {
        const row = db.select().from(snippetsSnippet).where(eq(snippetsSnippet.id, id)).get();
        if (
          !row ||
          (row.orgId !== null && row.orgId !== orgOf(call)) ||
          (row.ownerId !== null && row.ownerId !== call.userId) ||
          !inScope(await scopeOf(call), row)
        )
          throw new OperationError(404, "no such page");
        return row;
      };
      const mayWrite = async (call: Caller, row: Pick<Row, "orgId">) => {
        if (row.orgId === null && !(await ctx.can(call, "snippets:manageShared")))
          throw new OperationError(403, "only people who manage the shared library can change it");
      };
      const changed = (call: Caller) => ctx.emit(call, "changed", {});
      /** Page events for rules; private pages are nobody else's business. */
      const announce = async (call: Caller, event: "created" | "updated", r: Row) => {
        if (r.ownerId === null) await ctx.emit(call, event, facts(call, r));
      };
      const facts = (call: Caller, r: Row) => ({
        orgId: r.orgId ?? orgOf(call),
        pageId: r.id,
        ref: refOf("snippet", r.id),
        title: titleIn(json<Text>(r.title, {})),
        tags: json<string[]>(r.tags, []),
        shared: r.orgId === null,
        by: call.userId,
        day: iso(r.updatedAt).slice(0, 10),
        at: r.updatedAt,
      });
      const PAGE_FIELDS = [
        { path: "title", label: L("Title", "Název") },
        { path: "tags", label: L("Tags", "Štítky") },
        { path: "shared", label: L("In the shared library", "Ve sdílené knihovně"), kind: "boolean" as const },
        { path: "by", label: L("By", "Kdo"), kind: "person" as const },
        { path: "ref", label: L("The page", "Stránka"), kind: "ref" as const, ref: "snippet" },
      ];
      const automation = defineAutomation<Caller>({
        contract: snippetsContract,
        triggers: {
          created: { label: L("A page is created", "Vznikne stránka"), fields: PAGE_FIELDS, idFrom: ["pageId"] },
          updated: {
            label: L("A page is changed (once a day per page)", "Stránka se změní (jednou denně za stránku)"),
            fields: PAGE_FIELDS,
            idFrom: ["pageId", "day"],
          },
        },
        actions: {
          create: {
            label: L("Create a page", "Vytvořit stránku"),
            params: [
              { key: "title", label: L("Title", "Název"), kind: "text", required: true },
              { key: "text", label: L("Text", "Text"), kind: "longText" },
              { key: "tags", label: L("Tags (comma separated)", "Štítky (oddělené čárkou)"), kind: "text" },
            ],
            returns: [{ path: "ref", label: L("The new page", "Nová stránka"), kind: "ref", ref: "snippet" }],
            run: async (call, p, { language }) => {
              const self = (ctx.use as unknown as (c: typeof snippetsContract) => Client<typeof snippetsContract>)(snippetsContract);
              const page = await self.commands.create(call, {
                title: { [language]: String(p.title).slice(0, 200) },
                ...(p.text ? { body: { [language]: String(p.text).slice(0, 10_000) } } : {}),
                ...(p.tags
                  ? {
                      tags: String(p.tags)
                        .split(",")
                        .map((t) => t.trim().slice(0, 40))
                        .filter(Boolean)
                        .slice(0, 20),
                    }
                  : {}),
              });
              return { ref: refOf("snippet", page.id), pageId: page.id };
            },
          },
        },
      });

      // --- search by meaning ---------------------------------------------------------

      type Embeddable = { title: string; heading: string | null; text: string; page: Row };
      /** Stored vectors of these pages' sections by the embedder's model, by text hash. */
      const storedVectors = (pageIds: readonly number[]) => {
        const out = new Map<string, number[]>();
        for (let i = 0; i < pageIds.length; i += 500)
          for (const r of db
            .select()
            .from(snippetsEmbedding)
            .where(and(eq(snippetsEmbedding.model, embedder!.model), inArray(snippetsEmbedding.snippetId, pageIds.slice(i, i + 500))))
            .all())
            out.set(`${r.snippetId}:${r.hash}`, fromBlob(r.vector));
        return out;
      };
      const keep = (items: readonly { page: Row; hash: string }[], vectors: readonly number[][]) => {
        items.forEach(({ page, hash }, i) => {
          // The page may have changed or gone while the model worked: its vectors would be stale.
          const current = db.select({ updatedAt: snippetsSnippet.updatedAt }).from(snippetsSnippet).where(eq(snippetsSnippet.id, page.id)).get();
          if (!current || current.updatedAt !== page.updatedAt || !vectors[i]) return;
          db.insert(snippetsEmbedding)
            .values({ orgId: page.orgId, snippetId: page.id, model: embedder!.model, hash, vector: toBlob(vectors[i]!) })
            .onConflictDoNothing()
            .run();
        });
      };
      /** Embeds what's missing in batches, after the request that found it. */
      let filling = Promise.resolve();
      const fillLater = (items: readonly { page: Row; hash: string; text: string }[]) => {
        if (!items.length) return;
        filling = filling.then(async () => {
          for (let i = 0; i < items.length; i += embedBatch) {
            const batch = items.slice(i, i + embedBatch);
            try {
              keep(
                batch,
                await embedder!.embed(
                  batch.map((x) => x.text),
                  AbortSignal.timeout(60_000),
                ),
              );
            } catch {
              return; // The model is away; the next search tries again.
            }
          }
        });
      };
      /**
       * The question's vector and each passage's (stored, or made now for up
       * to `embedBatch` missing ones; the rest are made right after), or
       * undefined when the model doesn't answer in time.
       */
      const vectorsFor = async (query: string, passages: readonly Embeddable[]) => {
        const keyed = passages.map((p) => {
          const text = embeddingText(p);
          return { page: p.page, text, hash: sha256(text) };
        });
        const stored = storedVectors([...new Set(passages.map((p) => p.page.id))]);
        const missing = [...new Map(keyed.filter((k) => !stored.has(`${k.page.id}:${k.hash}`)).map((k) => [`${k.page.id}:${k.hash}`, k])).values()];
        const first = missing.slice(0, embedBatch);
        let made: number[][];
        try {
          made = await embedder!.embed([query, ...first.map((k) => k.text)], AbortSignal.timeout(options.embedTimeoutMs ?? 8000));
        } catch {
          return undefined;
        }
        const [queryVector, ...fresh] = made;
        if (!queryVector) return undefined;
        keep(first, fresh);
        first.forEach((k, i) => fresh[i] && stored.set(`${k.page.id}:${k.hash}`, fresh[i]!));
        fillLater(missing.slice(embedBatch));
        return { queryVector, vectors: keyed.map((k) => stored.get(`${k.page.id}:${k.hash}`)) };
      };
      // --- who's on a page -------------------------------------------------------------

      const PRESENCE_MS = 30_000;
      /** Per page, who is there and where: in memory, so per server process. */
      const presence = new Map<number, Map<number, { blockId: string | null; at: number }>>();
      const othersOn = (pageId: number, userId: number) => {
        const people = presence.get(pageId);
        if (!people) return [];
        const fresh = Date.now() - PRESENCE_MS;
        for (const [u, p] of people) if (p.at < fresh) people.delete(u);
        if (!people.size) presence.delete(pageId);
        return [...people].filter(([u]) => u !== userId).map(([u, p]) => ({ userId: u, blockId: p.blockId }));
      };

      /** A changed page's vectors go; its sections are embedded again when next searched. */
      const forget = (id: number) => db.delete(snippetsEmbedding).where(eq(snippetsEmbedding.snippetId, id)).run();

      /** Page titles (in `language` when they have it), to write `[[page:id]]` links out as text. */
      const titles = (rows: readonly Row[], language?: string) => {
        const byId = new Map(rows.map((r) => [r.id, json<Text>(r.title, {})]));
        return (id: number) => {
          const t = byId.get(id);
          return t ? titleIn(t, language) : undefined;
        };
      };
      /** Plain text per language from blocks, the other way from text. */
      const both = async (call: Caller, content: Content | undefined, body: Text | undefined): Promise<{ content?: string; body?: string }> => {
        if (content) {
          const rows = await visibleRows(call);
          return {
            content: JSON.stringify(content),
            body: JSON.stringify(
              Object.fromEntries(
                Object.entries(content)
                  .map(([lang, blocks]) => [lang, blocksToText(blocks, titles(rows, lang))])
                  .filter(([, text]) => text),
              ),
            ),
          };
        }
        if (body)
          return {
            body: JSON.stringify(body),
            content: JSON.stringify(Object.fromEntries(Object.entries(body).map(([lang, text]) => [lang, textToBlocks(text)]))),
          };
        return {};
      };

      /** A division the caller may keep pages for: one of the org's, and theirs. */
      const requireDivision = async (call: Caller, divisionId: number) => {
        const known = options.divisions && (await options.divisions.list(call, "en")).some((d) => d.id === divisionId);
        if (!known) throw new OperationError(400, "no such division");
        if (!inScope(await scopeOf(call), { divisionId })) throw new OperationError(403, "only for a division you work in");
      };
      /** Pages of a subtree kept for `divisionId`. */
      const keepFor = (rows: readonly Row[], divisionId: number | null) =>
        db
          .update(snippetsSnippet)
          .set({ divisionId })
          .where(
            inArray(
              snippetsSnippet.id,
              rows.map((r) => r.id),
            ),
          )
          .run();

      /** A page and everything under it. */
      const subtree = (root: Row): Row[] => {
        const all = db
          .select()
          .from(snippetsSnippet)
          .where(root.orgId === null ? isNull(snippetsSnippet.orgId) : eq(snippetsSnippet.orgId, root.orgId))
          .all();
        const out = [root];
        for (let i = 0; i < out.length; i++) out.push(...all.filter((r) => r.parentId === out[i]!.id));
        return out;
      };
      /** A library: an org's (or the shared one, `orgId` null), or someone's private pages in it. */
      type Library = Pick<Row, "orgId" | "ownerId">;
      const sameLibrary = (a: Library, b: Library) => a.orgId === b.orgId && a.ownerId === b.ownerId;
      const siblingsOf = (library: Library, parentId: number | null) =>
        db
          .select()
          .from(snippetsSnippet)
          .where(
            and(
              library.orgId === null ? isNull(snippetsSnippet.orgId) : eq(snippetsSnippet.orgId, library.orgId),
              library.ownerId === null ? isNull(snippetsSnippet.ownerId) : eq(snippetsSnippet.ownerId, library.ownerId),
              parentId === null ? isNull(snippetsSnippet.parentId) : eq(snippetsSnippet.parentId, parentId),
            ),
          )
          .all()
          .sort((a, b) => a.sort - b.sort || a.id - b.id);
      /** Puts `id` at `index` among the pages under `parentId`, renumbering them. */
      const placeAt = (row: Row, parentId: number | null, index: number) => {
        const order = siblingsOf(row, parentId).filter((r) => r.id !== row.id);
        order.splice(Math.min(index, order.length), 0, { ...row, parentId });
        order.forEach((r, i) =>
          db
            .update(snippetsSnippet)
            .set({ sort: i, ...(r.id === row.id ? { parentId } : {}) })
            .where(eq(snippetsSnippet.id, r.id))
            .run(),
        );
      };
      const parentFor = async (call: Caller, parentId: number | null | undefined, library: Library) => {
        if (parentId === null || parentId === undefined) return null;
        const parent = await visible(call, parentId);
        if (!sameLibrary(parent, library)) throw new OperationError(400, "a page goes under a page of the same library");
        return parent;
      };

      return {
        queries: {
          list: async (call, { includeArchived, tag, search }) => {
            const favorites = favoritesOf(call);
            return (await visibleRows(call))
              .filter((r) => includeArchived || !r.archived)
              .map((r) => toDto(r, favorites))
              .filter((s) => (!tag || s.tags.includes(tag)) && (!search || matches(s, search)))
              .sort((a, b) => Number(a.shared) - Number(b.shared) || a.sort - b.sort || a.id - b.id);
          },
          presence: async (call, { pageId }) => {
            await visible(call, pageId);
            return othersOn(pageId, call.userId);
          },
          divisions: async (call, { language }) => {
            if (!options.divisions) return [];
            const scope = await scopeOf(call);
            return (await options.divisions.list(call, language)).map((d) => ({ id: d.id, name: d.name, mine: scope === null || scope.includes(d.id) }));
          },
          automation: automation.catalog,
          lookup: defineRecords<Caller>({
            snippet: {
              label: { en: "Page", cs: "Stránka" },
              search: async (call, query, limit, language) =>
                (await visibleRows(call))
                  .filter((r) => !r.archived && Object.values(json<Text>(r.title, {})).some((t) => matchesQuery(t, query)))
                  .slice(0, limit)
                  .map((r) => ({ id: r.id, label: titleIn(json<Text>(r.title, {}), language) })),
              get: async (call, ids, language) =>
                (await visibleRows(call))
                  .filter((r) => ids.includes(String(r.id)))
                  .map((r) => ({ id: r.id, label: titleIn(json<Text>(r.title, {}), language) })),
            },
          }).lookup,
          context: async (call, { refs = [], query, language, limit = 10 }): Promise<ContextItem[]> => {
            const rows = (await visibleRows(call)).filter((r) => !r.archived);
            if (query !== undefined && !refs.length) {
              const q = query.trim().toLowerCase();
              return rows
                .filter((r) => Object.values(json<Text>(r.title, {})).some((t) => t.toLowerCase().includes(q)))
                .slice(0, limit)
                .map((r) => ({ ref: refOf("snippet", r.id), title: titleIn(json<Text>(r.title, {}), language), facts: {}, text: "", link: null }));
            }
            const wanted = new Set(refs);
            return rows
              .filter((r) => wanted.has(refOf("snippet", r.id)))
              .map((r) => {
                const content = contentOf(r);
                const lang = content[language]?.length ? language : (Object.keys(content).find((l) => content[l]!.length) ?? language);
                const text = blocksToText(content[lang] ?? [], titles(rows, lang));
                return {
                  ref: refOf("snippet", r.id),
                  title: titleIn(json<Text>(r.title, {}), language),
                  facts: { [language === "cs" ? "štítky" : "tags"]: json<string[]>(r.tags, []).join(", ") || null },
                  text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text,
                  link: { module: "snippets", page: "page", params: { id: r.id } },
                };
              });
          },
          knowledge: async (call, { query, language, limit, tags, refs }) => {
            const rows = (await visibleRows(call)).filter((r) => !r.archived);
            const wanted = refs && new Set(refs);
            const passages = rows
              .filter((r) => (!tags?.length || json<string[]>(r.tags, []).some((t) => tags.includes(t))) && (!wanted || wanted.has(refOf("snippet", r.id))))
              .flatMap((r) => {
                const content = contentOf(r);
                const lang = content[language]?.length ? language : Object.keys(content).find((l) => content[l]!.length);
                if (!lang) return [];
                const title = titleIn(json<Text>(r.title, {}), lang);
                return sectionsOf(content[lang]!, titles(rows, lang)).map((s) => ({
                  ref: refOf("snippet", r.id),
                  title,
                  heading: s.heading,
                  text: s.text,
                  link: { module: "snippets", page: "page", params: { id: r.id } },
                  page: r,
                }));
              });
            const out = ({ page: _page, ...p }: (typeof passages)[number] & { score: number }) => p;
            // Pages picked by hand come whole, in order, when there's nothing to search for.
            if (wanted && !query.trim()) return passages.slice(0, limit ?? 6).map((p) => out({ ...p, score: 0 }));
            if (!embedder || !query.trim()) return rankPassages(query, passages, limit ?? 6).map(out);
            const vectors = await vectorsFor(query, passages);
            return (vectors ? rankHybrid(query, passages, { ...vectors, limit: limit ?? 6 }) : rankPassages(query, passages, limit ?? 6)).map(out);
          },
        },
        commands: {
          create: async (call, { shared, private: own, divisionId, parentId, title, body, content, tags, sort, icon }) => {
            if (shared && own) throw new OperationError(400, "a page is shared or private, not both");
            if (divisionId !== undefined && (shared || own)) throw new OperationError(400, "only the org's pages are kept for a division");
            // Under a page, it joins that page's library.
            const above = parentId === null || parentId === undefined ? undefined : await visible(call, parentId);
            const library: Library = above
              ? { orgId: above.orgId, ownerId: above.ownerId }
              : { orgId: shared ? null : orgOf(call), ownerId: own ? call.userId : null };
            if ((shared && library.orgId !== null) || (own && library.ownerId === null))
              throw new OperationError(400, "a page goes under a page of the same library");
            const orgId = library.orgId;
            await mayWrite(call, { orgId });
            const parent = await parentFor(call, parentId, library);
            // Under a page, it's that page's division's.
            if (divisionId !== undefined && !parent) await requireDivision(call, divisionId);
            const t = now();
            const row = db
              .insert(snippetsSnippet)
              .values({
                orgId,
                ownerId: library.ownerId,
                divisionId: parent ? parent.divisionId : library.orgId !== null && library.ownerId === null ? (divisionId ?? null) : null,
                parentId: parent?.id ?? null,
                icon: icon ?? null,
                title: JSON.stringify(title ?? {}),
                body: "{}",
                ...(await both(call, content, body)),
                tags: JSON.stringify(tags ?? []),
                sort: sort ?? Math.max(-1, ...siblingsOf(library, parent?.id ?? null).map((r) => r.sort)) + 1,
                createdBy: call.userId,
                updatedBy: call.userId,
                createdAt: t,
                updatedAt: t,
              })
              .returning()
              .get();
            await changed(call);
            await announce(call, "created", row);
            return dtoOf(call, row.id);
          },
          update: async (call, { id, title, body, content, tags, sort, icon, base }) => {
            const row = await visible(call, id);
            await mayWrite(call, row);
            // Someone saved since this edit began: both go in, block by block.
            const merged = content && base && base.version !== row.version ? mergeContent(base.content, content, contentOf(row)) : content;
            db.update(snippetsSnippet)
              .set({
                ...(title ? { title: JSON.stringify(title) } : {}),
                ...(await both(call, merged, body)),
                ...(content || body ? { version: row.version + 1 } : {}),
                ...(tags ? { tags: JSON.stringify(tags) } : {}),
                ...(sort === undefined ? {} : { sort }),
                ...(icon === undefined ? {} : { icon }),
                updatedBy: call.userId,
                updatedAt: now(),
              })
              .where(eq(snippetsSnippet.id, id))
              .run();
            if (title || content || body) forget(id);
            await changed(call);
            await announce(call, "updated", db.select().from(snippetsSnippet).where(eq(snippetsSnippet.id, id)).get()!);
            return dtoOf(call, id);
          },
          setArchived: async (call, { id, archived }) => {
            const row = await visible(call, id);
            await mayWrite(call, row);
            const ids = subtree(row).map((r) => r.id);
            db.update(snippetsSnippet).set({ archived, updatedBy: call.userId, updatedAt: now() }).where(inArray(snippetsSnippet.id, ids)).run();
            // Restoring a page under an archived one brings it back at the top.
            if (!archived && row.parentId !== null && db.select().from(snippetsSnippet).where(eq(snippetsSnippet.id, row.parentId)).get()?.archived)
              db.update(snippetsSnippet).set({ parentId: null }).where(eq(snippetsSnippet.id, id)).run();
            await changed(call);
            return dtoOf(call, id);
          },
          automate: automation.automate,
          move: async (call, { id, shared }) => {
            const row = await visible(call, id);
            if (row.ownerId !== null) throw new OperationError(409, "a private page goes back to the org's pages first");
            if (!(await ctx.can(call, "snippets:manageShared"))) throw new OperationError(403, "moving pages needs snippets:manageShared");
            const orgId = shared ? null : orgOf(call);
            const ids = subtree(row).map((r) => r.id);
            // The shared library has no divisions.
            db.update(snippetsSnippet)
              .set({ orgId, updatedAt: now(), ...(shared ? { divisionId: null } : {}) })
              .where(inArray(snippetsSnippet.id, ids))
              .run();
            if (!sameLibrary(row, { orgId, ownerId: null })) db.update(snippetsSnippet).set({ parentId: null }).where(eq(snippetsSnippet.id, id)).run();
            await changed(call);
            return dtoOf(call, id);
          },
          setPrivate: async (call, { id, private: own }) => {
            const row = await visible(call, id);
            if (row.orgId === null) throw new OperationError(409, "pages of the shared library aren't anyone's");
            if (own === (row.ownerId !== null)) return dtoOf(call, id);
            const pages = subtree(row).filter((r) => r.ownerId === row.ownerId);
            // Nobody's work disappears from the team: only what the caller wrote goes private.
            if (own && pages.some((r) => r.createdBy !== call.userId))
              throw new OperationError(403, "only pages you wrote (with their subpages) can be made private");
            const ownerId = own ? call.userId : null;
            db.update(snippetsSnippet)
              .set({ ownerId, updatedAt: now(), ...(own ? { divisionId: null } : {}) })
              .where(
                inArray(
                  snippetsSnippet.id,
                  pages.map((r) => r.id),
                ),
              )
              .run();
            // Away from its parent's library, it goes to the top of its new one.
            if (row.parentId !== null) {
              db.update(snippetsSnippet).set({ parentId: null }).where(eq(snippetsSnippet.id, id)).run();
              placeAt({ ...row, ownerId, parentId: null }, null, Number.MAX_SAFE_INTEGER);
            }
            // Others' favourites of a page gone private go.
            if (own)
              db.delete(snippetsFavorite)
                .where(
                  and(
                    inArray(
                      snippetsFavorite.snippetId,
                      pages.map((r) => r.id),
                    ),
                    ne(snippetsFavorite.userId, call.userId),
                  ),
                )
                .run();
            await changed(call);
            return dtoOf(call, id);
          },
          here: async (call, { pageId, blockId, away }) => {
            await visible(call, pageId);
            const people = presence.get(pageId) ?? new Map<number, { blockId: string | null; at: number }>();
            const before = people.get(call.userId);
            if (away) people.delete(call.userId);
            else people.set(call.userId, { blockId, at: Date.now() });
            if (people.size) presence.set(pageId, people);
            else presence.delete(pageId);
            // The others hear when someone comes, goes or moves; a heartbeat alone stays quiet.
            if (away ? before : !before || before.blockId !== blockId) await ctx.emit(call, "presence", { pageId });
            return {};
          },
          setDivision: async (call, { id, divisionId }) => {
            const row = await visible(call, id);
            if (row.orgId === null || row.ownerId !== null) throw new OperationError(409, "only the org's pages are kept for a division");
            await mayWrite(call, row);
            if (divisionId !== null) await requireDivision(call, divisionId);
            if (row.divisionId === divisionId) return dtoOf(call, id);
            keepFor(subtree(row), divisionId);
            // Apart from its page's division, it goes to the top.
            const parent = row.parentId === null ? undefined : db.select().from(snippetsSnippet).where(eq(snippetsSnippet.id, row.parentId)).get();
            if (parent && parent.divisionId !== divisionId) {
              db.update(snippetsSnippet).set({ parentId: null }).where(eq(snippetsSnippet.id, id)).run();
              placeAt({ ...row, divisionId, parentId: null }, null, Number.MAX_SAFE_INTEGER);
            }
            db.update(snippetsSnippet).set({ updatedAt: now(), updatedBy: call.userId }).where(eq(snippetsSnippet.id, id)).run();
            await changed(call);
            return dtoOf(call, id);
          },
          place: async (call, { id, parentId, index }) => {
            const row = await visible(call, id);
            await mayWrite(call, row);
            const parent = await parentFor(call, parentId, row);
            if (parent && subtree(row).some((r) => r.id === parent.id)) throw new OperationError(400, "a page can't go under itself or its own subpages");
            placeAt(row, parent?.id ?? null, index);
            // Under a page, it and its subpages are that page's division's.
            if (parent && parent.divisionId !== row.divisionId) keepFor(subtree(row), parent.divisionId);
            db.update(snippetsSnippet).set({ updatedAt: now() }).where(eq(snippetsSnippet.id, id)).run();
            await changed(call);
            return dtoOf(call, id);
          },
          duplicate: async (call, { id }) => {
            const row = await visible(call, id);
            await mayWrite(call, row);
            const t = now();
            const { id: _, ...copy } = row;
            const created = db
              .insert(snippetsSnippet)
              .values({ ...copy, archived: false, createdBy: call.userId, updatedBy: call.userId, createdAt: t, updatedAt: t })
              .returning()
              .get();
            const siblings = siblingsOf(row, row.parentId);
            placeAt(created, row.parentId, siblings.findIndex((r) => r.id === row.id) + 1);
            await changed(call);
            return dtoOf(call, created.id);
          },
          setFavorite: async (call, { id, favorite }) => {
            await visible(call, id);
            const where = and(eq(snippetsFavorite.orgId, orgOf(call)), eq(snippetsFavorite.userId, call.userId), eq(snippetsFavorite.snippetId, id));
            if (!favorite) db.delete(snippetsFavorite).where(where).run();
            else if (!db.select().from(snippetsFavorite).where(where).get())
              db.insert(snippetsFavorite)
                .values({ orgId: orgOf(call), userId: call.userId, snippetId: id, createdAt: now() })
                .run();
            await changed(call);
            return dtoOf(call, id);
          },
        },
      };
    },
  });
}

export const snippetsServer = createSnippetsServer();
