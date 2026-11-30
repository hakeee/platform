import { OperationError } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { iso, json, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { and, eq, isNull, or } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { snippetsContract, type Snippet } from "./contract.js";
import * as schema from "./schema.js";

const { snippetsSnippet } = schema;
type Row = typeof snippetsSnippet.$inferSelect;

const toDto = (r: Row): Snippet => ({
  id: r.id,
  shared: r.orgId === null,
  title: json(r.title, {}),
  body: json(r.body, {}),
  tags: json(r.tags, []),
  sort: r.sort,
  archived: r.archived,
  updatedAt: iso(r.updatedAt),
});

const matches = (s: Snippet, search: string) => {
  const q = search.toLowerCase();
  return [...Object.values(s.title), ...Object.values(s.body), ...s.tags].some((t) => t.toLowerCase().includes(q));
};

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
          return n ? { snippetsWritten: n } : undefined;
        },
        // Snippets are the organization's texts; only the author link goes.
        erase: (_call, userId) => ({ anonymized: db.update(snippetsSnippet).set({ createdBy: null }).where(eq(snippetsSnippet.createdBy, userId)).run().changes }),
      });

      /** A snippet the caller's org may see (its own or a shared one), or 404. */
      const visible = (call: Parameters<typeof orgOf>[0], id: number) => {
        const row = db.select().from(snippetsSnippet).where(eq(snippetsSnippet.id, id)).get();
        if (!row || (row.orgId !== null && row.orgId !== orgOf(call))) throw new OperationError(404, "no such snippet");
        return row;
      };
      const mayWrite = async (call: Parameters<typeof orgOf>[0], row: Pick<Row, "orgId">) => {
        if (row.orgId === null && !(await ctx.can(call, "snippets:manageShared"))) throw new OperationError(403, "only people who manage the shared library can change it");
      };
      const changed = (call: Parameters<typeof orgOf>[0]) => ctx.emit(call, "changed", {});

      return {
        queries: {
          list: (call, { includeArchived, tag, search }) =>
            db
              .select()
              .from(snippetsSnippet)
              .where(and(or(eq(snippetsSnippet.orgId, orgOf(call)), isNull(snippetsSnippet.orgId)), includeArchived ? undefined : eq(snippetsSnippet.archived, false)))
              .all()
              .map(toDto)
              .filter((s) => (!tag || s.tags.includes(tag)) && (!search || matches(s, search)))
              .sort((a, b) => Number(a.shared) - Number(b.shared) || a.sort - b.sort || a.id - b.id),
        },
        commands: {
          create: async (call, { shared, title, body, tags, sort }) => {
            const orgId = shared ? null : orgOf(call);
            await mayWrite(call, { orgId });
            const t = now();
            const row = db
              .insert(snippetsSnippet)
              .values({ orgId, title: JSON.stringify(title), body: JSON.stringify(body), tags: JSON.stringify(tags ?? []), sort: sort ?? 0, createdBy: call.userId, createdAt: t, updatedAt: t })
              .returning()
              .get();
            await changed(call);
            return toDto(row);
          },
          update: async (call, { id, title, body, tags, sort }) => {
            const row = visible(call, id);
            await mayWrite(call, row);
            const updated = db
              .update(snippetsSnippet)
              .set({ title: JSON.stringify(title), body: JSON.stringify(body), ...(tags ? { tags: JSON.stringify(tags) } : {}), ...(sort === undefined ? {} : { sort }), updatedAt: now() })
              .where(eq(snippetsSnippet.id, id))
              .returning()
              .get();
            await changed(call);
            return toDto(updated);
          },
          setArchived: async (call, { id, archived }) => {
            const row = visible(call, id);
            await mayWrite(call, row);
            const updated = db.update(snippetsSnippet).set({ archived, updatedAt: now() }).where(eq(snippetsSnippet.id, id)).returning().get();
            await changed(call);
            return toDto(updated);
          },
          move: async (call, { id, shared }) => {
            visible(call, id);
            if (!(await ctx.can(call, "snippets:manageShared"))) throw new OperationError(403, "moving snippets needs snippets:manageShared");
            const updated = db.update(snippetsSnippet).set({ orgId: shared ? null : orgOf(call), updatedAt: now() }).where(eq(snippetsSnippet.id, id)).returning().get();
            await changed(call);
            return toDto(updated);
          },
        },
      };
    },
  });
}

export const snippetsServer = createSnippetsServer();
