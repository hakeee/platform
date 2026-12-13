import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type CallContext, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, json, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import type { Label } from "@hakeee/module-kit/automation";
import { checkAnswers, type Answers, type FormField } from "@hakeee/module-kit/forms";
import type { ContextItem } from "@hakeee/module-kit/knowledge";
import { defineMetrics, type MetricSpec } from "@hakeee/module-kit/metrics";
import { defineRecords, matchesQuery } from "@hakeee/module-kit/records";
import { and, count, desc, eq, gte, inArray, lte, max } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { collectionsContract, type Collection, type CollectionEntry } from "./contract.js";
import * as schema from "./schema.js";

const { collectionsCollection, collectionsEntry } = schema;
type CollectionRow = typeof collectionsCollection.$inferSelect;
type EntryRow = typeof collectionsEntry.$inferSelect;
const VALUES = "collections.entry.values";
const L = (en: string, cs: string): Label => ({ en, cs });
const DAY = 86_400_000;

export type CollectionsOptions = ModuleOptions;

export function createCollectionsServer(options: CollectionsOptions = {}) {
  const { orgOf, now } = resolveOptions(options);
  return defineServerModule({
    contract: collectionsContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const mine = (call: Caller) => and(eq(collectionsCollection.orgId, orgOf(call)), eq(collectionsCollection.ownerId, call.userId));
      const rowsOf = (call: Caller) => db.select().from(collectionsCollection).where(mine(call)).orderBy(collectionsCollection.name).all();
      const fieldsOf = (r: CollectionRow) => json<FormField[]>(r.fields, []);
      const toDto = (r: CollectionRow): Collection => {
        const stats = db
          .select({ n: count(), last: max(collectionsEntry.createdAt) })
          .from(collectionsEntry)
          .where(and(eq(collectionsEntry.orgId, r.orgId), eq(collectionsEntry.collectionId, r.id)))
          .get();
        return {
          id: r.id,
          name: r.name,
          fields: fieldsOf(r),
          entries: stats?.n ?? 0,
          lastAddedAt: isoOrNull(stats?.last),
          createdAt: iso(r.createdAt),
          updatedAt: iso(r.updatedAt),
        };
      };
      /** The caller's collection; anyone else's doesn't exist for them. */
      const collectionFor = (call: Caller, id: number) => {
        const row = db
          .select()
          .from(collectionsCollection)
          .where(and(mine(call), eq(collectionsCollection.id, id)))
          .get();
        if (!row) throw new OperationError(404, "no such collection");
        return row;
      };
      /** The caller's collection, if they may do `op` on that one (a session may be granted some lists only). */
      const allowed = async (call: Caller, op: string, id: number) => {
        const row = collectionFor(call, id);
        if (!(await ctx.can(call, `collections:${op}`, collectionsContract.resources.collection.of(id))))
          throw new OperationError(403, `not allowed: collections:${op} on this collection`);
        return row;
      };
      const entryFor = (call: Caller, id: number) => {
        const row = db
          .select()
          .from(collectionsEntry)
          .where(and(eq(collectionsEntry.orgId, orgOf(call)), eq(collectionsEntry.ownerId, call.userId), eq(collectionsEntry.id, id)))
          .get();
        if (!row) throw new OperationError(404, "no such entry");
        return row;
      };
      const entryDto = (call: CallContext, r: EntryRow): CollectionEntry => ({
        id: r.id,
        collectionId: r.collectionId,
        values: JSON.parse(call.vault.decryptString(VALUES, r.values)) as Answers,
        createdAt: iso(r.createdAt),
        updatedAt: iso(r.updatedAt),
      });
      const checked = (fields: readonly FormField[], given: Record<string, unknown>) => {
        const { answers, problems } = checkAnswers(fields, given);
        if (problems.length) throw new OperationError(400, `check these fields: ${problems.map((p) => `${p.key} (${p.problem})`).join(", ")}`);
        if (!Object.keys(answers).length) throw new OperationError(400, "an empty entry");
        return answers;
      };
      const changed = (call: Caller) => ctx.emit(call, "changed", {});

      const records = defineRecords<Caller>({
        collection: {
          label: L("Collection", "Sbírka"),
          search: (call, query, limit) =>
            rowsOf(call)
              .filter((r) => !query.trim() || matchesQuery(r.name, query))
              .slice(0, limit)
              .map((r) => ({ id: r.id, label: r.name })),
          get: (call, ids) =>
            rowsOf(call)
              .filter((r) => ids.includes(String(r.id)))
              .map((r) => ({ id: r.id, label: r.name })),
        },
      });

      /** Entries added per day, in one collection or all of the caller's. */
      const addedOn = (call: Caller, from: string, to: string, collectionId?: number) =>
        db
          .select({ createdAt: collectionsEntry.createdAt })
          .from(collectionsEntry)
          .where(
            and(
              eq(collectionsEntry.orgId, orgOf(call)),
              eq(collectionsEntry.ownerId, call.userId),
              collectionId === undefined ? undefined : eq(collectionsEntry.collectionId, collectionId),
              gte(collectionsEntry.createdAt, Date.parse(`${from}T00:00:00Z`)),
              lte(collectionsEntry.createdAt, Date.parse(`${to}T00:00:00Z`) + DAY - 1),
            ),
          )
          .all()
          .map((r) => ({ date: iso(r.createdAt).slice(0, 10), value: 1 }));
      /** The caller's metrics: all collections, and one per collection (`added.<id>`). */
      const metricsFor = (call: Caller) => {
        const specs: Record<string, MetricSpec<Caller>> = {
          added: { label: L("Entries added", "Přidané záznamy"), unit: "count", points: (c, from, to) => addedOn(c, from, to) },
        };
        for (const r of rowsOf(call))
          specs[`added.${r.id}`] = {
            label: { en: `Added to ${r.name}`, cs: `Přidáno do: ${r.name}` },
            unit: "count",
            points: (c, from, to) => addedOn(c, from, to, r.id),
          };
        return defineMetrics(specs, { error: (m) => new OperationError(400, m) });
      };

      const KIND = {
        text: "text",
        longText: "long text",
        number: "number",
        date: "date",
        choice: "one of",
        multiChoice: "some of",
        yesNo: "yes/no",
        signature: "signature",
        info: "",
      };
      const contextOf = (r: CollectionRow, language: string): ContextItem => {
        const c = toDto(r);
        const fields = c.fields
          .filter((f) => f.kind !== "info")
          .map((f) => `${f.label} (${KIND[f.kind]}${f.choices?.length ? `: ${f.choices.join(", ")}` : ""})`)
          .join("; ");
        return {
          ref: `collection:${r.id}`,
          title: language === "cs" ? `Sbírka ${r.name}` : `Collection ${r.name}`,
          facts: { entries: c.entries, lastAdded: c.lastAddedAt?.slice(0, 10) ?? null },
          text: language === "cs" ? `Pole: ${fields}. Záznamy jsou šifrované a sem nepatří.` : `Fields: ${fields}. Entries are encrypted and not included.`,
          link: { module: "collections", page: "detail", params: { id: r.id } },
        };
      };

      ctx.privacy.handle("user", {
        export: (call, userId) => {
          const collections = db.select().from(collectionsCollection).where(eq(collectionsCollection.ownerId, userId)).all();
          if (!collections.length) return undefined;
          // Entries are encrypted with the person's vault: readable only when they export their own data, unlocked.
          const own = call.vault && call.userId === userId;
          return {
            collections: collections.map((r) => {
              const entries = db.select().from(collectionsEntry).where(eq(collectionsEntry.collectionId, r.id)).all();
              return {
                orgId: r.orgId,
                name: r.name,
                fields: fieldsOf(r),
                entries: own ? entries.map((e) => entryDto(call as CallContext, e)) : entries.length,
              };
            }),
          };
        },
        erase: (_call, userId) => ({
          removed:
            db.delete(collectionsEntry).where(eq(collectionsEntry.ownerId, userId)).run().changes +
            db.delete(collectionsCollection).where(eq(collectionsCollection.ownerId, userId)).run().changes,
        }),
      });

      return {
        queries: {
          list: (call) => rowsOf(call).map(toDto),
          get: async (call, { id }) => toDto(await allowed(call, "get", id)),
          entries: async (call, { collectionId, limit = 200 }) => {
            await allowed(call, "entries", collectionId);
            return db
              .select()
              .from(collectionsEntry)
              .where(and(eq(collectionsEntry.orgId, orgOf(call)), eq(collectionsEntry.collectionId, collectionId)))
              .orderBy(desc(collectionsEntry.createdAt), desc(collectionsEntry.id))
              .limit(limit)
              .all()
              .map((r) => entryDto(call, r));
          },
          labels: (call, { ids }) => {
            const names = new Map(
              ids.length
                ? db
                    .select()
                    .from(collectionsCollection)
                    .where(and(mine(call), inArray(collectionsCollection.id, ids)))
                    .all()
                    .map((r) => [r.id, r.name])
                : [],
            );
            return ids.map((id) => ({ id, label: names.get(id) ?? null }));
          },
          lookup: records.lookup,
          context: (call, { refs, query, language, limit = 5 }) => {
            const rows = rowsOf(call);
            const wanted = refs
              ? rows.filter((r) => refs.includes(`collection:${r.id}`))
              : query !== undefined
                ? rows.filter((r) => matchesQuery(r.name, query)).slice(0, limit)
                : [];
            return wanted.map((r) => contextOf(r, language));
          },
          metrics: (call, input) => metricsFor(call).catalog(call, input),
          measure: (call, input) => metricsFor(call).measure(call, input),
        },
        commands: {
          create: (call, { name, fields }) => {
            const t = now();
            const row = db
              .insert(collectionsCollection)
              .values({ orgId: orgOf(call), ownerId: call.userId, name, fields: JSON.stringify(fields), createdAt: t, updatedAt: t })
              .returning()
              .get();
            changed(call);
            return toDto(row);
          },
          update: async (call, { id, name, fields }) => {
            await allowed(call, "update", id);
            db.update(collectionsCollection)
              .set({ ...(name !== undefined ? { name } : {}), ...(fields !== undefined ? { fields: JSON.stringify(fields) } : {}), updatedAt: now() })
              .where(eq(collectionsCollection.id, id))
              .run();
            changed(call);
            return toDto(collectionFor(call, id));
          },
          remove: async (call, { id }) => {
            await allowed(call, "remove", id);
            const entries = db.delete(collectionsEntry).where(eq(collectionsEntry.collectionId, id)).run().changes;
            db.delete(collectionsCollection).where(eq(collectionsCollection.id, id)).run();
            changed(call);
            return { removed: entries + 1 };
          },
          add: async (call, { collectionId, values }) => {
            const collection = await allowed(call, "add", collectionId);
            const answers = checked(fieldsOf(collection), values);
            const t = now();
            const row = db
              .insert(collectionsEntry)
              .values({
                orgId: orgOf(call),
                collectionId,
                ownerId: call.userId,
                values: call.vault.encryptString(VALUES, JSON.stringify(answers)),
                createdAt: t,
                updatedAt: t,
              })
              .returning()
              .get();
            changed(call);
            return entryDto(call, row);
          },
          edit: async (call, { id, values }) => {
            const entry = entryFor(call, id);
            const answers = checked(fieldsOf(await allowed(call, "edit", entry.collectionId)), values);
            db.update(collectionsEntry)
              .set({ values: call.vault.encryptString(VALUES, JSON.stringify(answers)), updatedAt: now() })
              .where(eq(collectionsEntry.id, id))
              .run();
            changed(call);
            return entryDto(call, entryFor(call, id));
          },
          removeEntry: async (call, { id }) => {
            const entry = db
              .select()
              .from(collectionsEntry)
              .where(and(eq(collectionsEntry.orgId, orgOf(call)), eq(collectionsEntry.ownerId, call.userId), eq(collectionsEntry.id, id)))
              .get();
            if (entry) await allowed(call, "removeEntry", entry.collectionId);
            const removed = db
              .delete(collectionsEntry)
              .where(and(eq(collectionsEntry.orgId, orgOf(call)), eq(collectionsEntry.ownerId, call.userId), eq(collectionsEntry.id, id)))
              .run().changes;
            if (removed) changed(call);
            return { removed: removed > 0 };
          },
        },
      };
    },
  });
}
