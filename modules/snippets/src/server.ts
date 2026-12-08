import { OperationError, type Client } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, json, refOf, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { defineAutomation, type Label } from "@hakeee/module-kit/automation";
import { rankPassages, type ContextItem } from "@hakeee/module-kit/knowledge";
import { defineRecords, matchesQuery } from "@hakeee/module-kit/records";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { blocksToText, textToBlocks, type Block } from "./blocks.js";
import { snippetsContract, type Snippet } from "./contract.js";
import * as schema from "./schema.js";

const { snippetsSnippet, snippetsFavorite } = schema;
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

export function createSnippetsServer(options: ModuleOptions = {}) {
  const { orgOf, now } = resolveOptions(options);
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
          return n || favorites ? { pagesWritten: n, favorites } : undefined;
        },
        // Pages are the organization's texts; only the links to the person go.
        erase: (_call, userId) => {
          let anonymized = db.update(snippetsSnippet).set({ createdBy: null }).where(eq(snippetsSnippet.createdBy, userId)).run().changes;
          anonymized += db.update(snippetsSnippet).set({ updatedBy: null }).where(eq(snippetsSnippet.updatedBy, userId)).run().changes;
          anonymized += db.delete(snippetsFavorite).where(eq(snippetsFavorite.userId, userId)).run().changes;
          return { anonymized };
        },
      });

      /** Every page the caller's org sees: its own and the shared library's. */
      const visibleRows = (call: Caller) =>
        db
          .select()
          .from(snippetsSnippet)
          .where(or(eq(snippetsSnippet.orgId, orgOf(call)), isNull(snippetsSnippet.orgId)))
          .all();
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
        parentId: r.parentId,
        icon: r.icon,
        title: json(r.title, {}),
        body: json(r.body, {}),
        content: contentOf(r),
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

      /** A page the caller's org may see (its own or a shared one), or 404. */
      const visible = (call: Caller, id: number) => {
        const row = db.select().from(snippetsSnippet).where(eq(snippetsSnippet.id, id)).get();
        if (!row || (row.orgId !== null && row.orgId !== orgOf(call))) throw new OperationError(404, "no such page");
        return row;
      };
      const mayWrite = async (call: Caller, row: Pick<Row, "orgId">) => {
        if (row.orgId === null && !(await ctx.can(call, "snippets:manageShared")))
          throw new OperationError(403, "only people who manage the shared library can change it");
      };
      const changed = (call: Caller) => ctx.emit(call, "changed", {});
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

      /** Page titles (in `language` when they have it), to write `[[page:id]]` links out as text. */
      const titles = (rows: readonly Row[], language?: string) => {
        const byId = new Map(rows.map((r) => [r.id, json<Text>(r.title, {})]));
        return (id: number) => {
          const t = byId.get(id);
          return t ? titleIn(t, language) : undefined;
        };
      };
      /** Plain text per language from blocks, the other way from text. */
      const both = (call: Caller, content: Content | undefined, body: Text | undefined): { content?: string; body?: string } => {
        if (content) {
          const rows = visibleRows(call);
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
      const sameLibrary = (a: Pick<Row, "orgId">, b: Pick<Row, "orgId">) => a.orgId === b.orgId;
      const siblingsOf = (orgId: number | null, parentId: number | null) =>
        db
          .select()
          .from(snippetsSnippet)
          .where(
            and(
              orgId === null ? isNull(snippetsSnippet.orgId) : eq(snippetsSnippet.orgId, orgId),
              parentId === null ? isNull(snippetsSnippet.parentId) : eq(snippetsSnippet.parentId, parentId),
            ),
          )
          .all()
          .sort((a, b) => a.sort - b.sort || a.id - b.id);
      /** Puts `id` at `index` among the pages under `parentId`, renumbering them. */
      const placeAt = (row: Row, parentId: number | null, index: number) => {
        const order = siblingsOf(row.orgId, parentId).filter((r) => r.id !== row.id);
        order.splice(Math.min(index, order.length), 0, { ...row, parentId });
        order.forEach((r, i) =>
          db
            .update(snippetsSnippet)
            .set({ sort: i, ...(r.id === row.id ? { parentId } : {}) })
            .where(eq(snippetsSnippet.id, r.id))
            .run(),
        );
      };
      const parentFor = (call: Caller, parentId: number | null | undefined, orgId: number | null) => {
        if (parentId === null || parentId === undefined) return null;
        const parent = visible(call, parentId);
        if (!sameLibrary(parent, { orgId })) throw new OperationError(400, "a page goes under a page of the same library");
        return parent;
      };

      return {
        queries: {
          list: (call, { includeArchived, tag, search }) => {
            const favorites = favoritesOf(call);
            return visibleRows(call)
              .filter((r) => includeArchived || !r.archived)
              .map((r) => toDto(r, favorites))
              .filter((s) => (!tag || s.tags.includes(tag)) && (!search || matches(s, search)))
              .sort((a, b) => Number(a.shared) - Number(b.shared) || a.sort - b.sort || a.id - b.id);
          },
          automation: automation.catalog,
          lookup: defineRecords<Caller>({
            snippet: {
              label: { en: "Page", cs: "Stránka" },
              search: (call, query, limit, language) =>
                visibleRows(call)
                  .filter((r) => !r.archived && Object.values(json<Text>(r.title, {})).some((t) => matchesQuery(t, query)))
                  .slice(0, limit)
                  .map((r) => ({ id: r.id, label: titleIn(json<Text>(r.title, {}), language) })),
              get: (call, ids, language) =>
                visibleRows(call)
                  .filter((r) => ids.includes(String(r.id)))
                  .map((r) => ({ id: r.id, label: titleIn(json<Text>(r.title, {}), language) })),
            },
          }).lookup,
          context: (call, { refs = [], query, language, limit = 10 }): ContextItem[] => {
            const rows = visibleRows(call).filter((r) => !r.archived);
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
          knowledge: (call, { query, language, limit, tags, refs }) => {
            const rows = visibleRows(call).filter((r) => !r.archived);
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
                }));
              });
            // Pages picked by hand come whole, in order, when there's nothing to search for.
            if (wanted && !query.trim()) return passages.slice(0, limit ?? 6).map((p) => ({ ...p, score: 0 }));
            return rankPassages(query, passages, limit ?? 6);
          },
        },
        commands: {
          create: async (call, { shared, parentId, title, body, content, tags, sort, icon }) => {
            const orgId = shared ? null : orgOf(call);
            await mayWrite(call, { orgId });
            const parent = parentFor(call, parentId, orgId);
            const t = now();
            const row = db
              .insert(snippetsSnippet)
              .values({
                orgId,
                parentId: parent?.id ?? null,
                icon: icon ?? null,
                title: JSON.stringify(title ?? {}),
                body: "{}",
                ...both(call, content, body),
                tags: JSON.stringify(tags ?? []),
                sort: sort ?? Math.max(-1, ...siblingsOf(orgId, parent?.id ?? null).map((r) => r.sort)) + 1,
                createdBy: call.userId,
                updatedBy: call.userId,
                createdAt: t,
                updatedAt: t,
              })
              .returning()
              .get();
            await changed(call);
            await ctx.emit(call, "created", facts(call, row));
            return dtoOf(call, row.id);
          },
          update: async (call, { id, title, body, content, tags, sort, icon }) => {
            const row = visible(call, id);
            await mayWrite(call, row);
            db.update(snippetsSnippet)
              .set({
                ...(title ? { title: JSON.stringify(title) } : {}),
                ...both(call, content, body),
                ...(tags ? { tags: JSON.stringify(tags) } : {}),
                ...(sort === undefined ? {} : { sort }),
                ...(icon === undefined ? {} : { icon }),
                updatedBy: call.userId,
                updatedAt: now(),
              })
              .where(eq(snippetsSnippet.id, id))
              .run();
            await changed(call);
            await ctx.emit(call, "updated", facts(call, db.select().from(snippetsSnippet).where(eq(snippetsSnippet.id, id)).get()!));
            return dtoOf(call, id);
          },
          setArchived: async (call, { id, archived }) => {
            const row = visible(call, id);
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
            const row = visible(call, id);
            if (!(await ctx.can(call, "snippets:manageShared"))) throw new OperationError(403, "moving pages needs snippets:manageShared");
            const orgId = shared ? null : orgOf(call);
            const ids = subtree(row).map((r) => r.id);
            db.update(snippetsSnippet).set({ orgId, updatedAt: now() }).where(inArray(snippetsSnippet.id, ids)).run();
            if (!sameLibrary(row, { orgId })) db.update(snippetsSnippet).set({ parentId: null }).where(eq(snippetsSnippet.id, id)).run();
            await changed(call);
            return dtoOf(call, id);
          },
          place: async (call, { id, parentId, index }) => {
            const row = visible(call, id);
            await mayWrite(call, row);
            const parent = parentFor(call, parentId, row.orgId);
            if (parent && subtree(row).some((r) => r.id === parent.id)) throw new OperationError(400, "a page can't go under itself or its own subpages");
            placeAt(row, parent?.id ?? null, index);
            db.update(snippetsSnippet).set({ updatedAt: now() }).where(eq(snippetsSnippet.id, id)).run();
            await changed(call);
            return dtoOf(call, id);
          },
          duplicate: async (call, { id }) => {
            const row = visible(call, id);
            await mayWrite(call, row);
            const t = now();
            const { id: _, ...copy } = row;
            const created = db
              .insert(snippetsSnippet)
              .values({ ...copy, archived: false, createdBy: call.userId, updatedBy: call.userId, createdAt: t, updatedAt: t })
              .returning()
              .get();
            const siblings = siblingsOf(row.orgId, row.parentId);
            placeAt(created, row.parentId, siblings.findIndex((r) => r.id === row.id) + 1);
            await changed(call);
            return dtoOf(call, created.id);
          },
          setFavorite: async (call, { id, favorite }) => {
            visible(call, id);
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
