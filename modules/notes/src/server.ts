import { OperationError, type Client } from "@hakeee/module-host";
import { defineServerModule, type CallContext, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, json, mentions, parseRef, resolveOptions, type ModuleOptions, type RefAccess } from "@hakeee/module-kit";
import { defineAutomation, type Label } from "@hakeee/module-kit/automation";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { notesContract, type Note, type TargetSummary } from "./contract.js";
import * as schema from "./schema.js";

const { notesNote } = schema;
type Row = typeof notesNote.$inferSelect;
const CONTEXT = "notes:note";
const L = (en: string, cs: string): Label => ({ en, cs });

export interface NotesOptions extends ModuleOptions {
  /**
   * Who may read or write notes on a target: usually "may this caller see that
   * record", asked of the owning module. Targets of a type with no rule are refused.
   */
  access: Readonly<Record<string, RefAccess>>;
  /** AI context (`context` query): how many of the latest notes per record, default 5. */
  contextNotes?: number;
  /** Privacy: which target type is the client subject (`client:<id>` notes are about that client). Default `client`. */
  clientTarget?: string;
}

export function createNotesServer(options: NotesOptions) {
  const { orgOf, now } = resolveOptions(options);
  const clientTarget = options.clientTarget ?? "client";
  return defineServerModule({
    contract: notesContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;

      const toDto = (r: Row, text: string | null): Note => ({
        id: r.id,
        target: r.target,
        authorId: r.authorId,
        visibility: r.visibility,
        status: r.status,
        authorShown: r.authorShown,
        text,
        snippetIds: json(r.snippetIds, []),
        createdAt: iso(r.createdAt),
        updatedAt: iso(r.updatedAt),
        sentAt: isoOrNull(r.sentAt),
      });
      const shared = (r: Row) => toDto(r, r.visibility === "private" ? null : r.text);

      const allowed = async (call: Caller, target: string, mode: "read" | "write") => {
        const ref = parseRef(target);
        const rule = ref && options.access[ref.type];
        return !!rule && !!ref && (await rule(call, ref, mode));
      };
      const requireAccess = async (call: Caller, target: string, mode: "read" | "write") => {
        if (!(await allowed(call, target, mode))) throw new OperationError(404, "no such record");
      };
      /** A note in the caller's org, on a target they may see; others' private notes don't exist for them. */
      const noteFor = async (call: Caller, id: number) => {
        const row = db
          .select()
          .from(notesNote)
          .where(and(eq(notesNote.id, id), eq(notesNote.orgId, orgOf(call))))
          .get();
        if (!row || (row.visibility === "private" && row.authorId !== call.userId) || !(await allowed(call, row.target, "read")))
          throw new OperationError(404, "no such note");
        return row;
      };
      const mayChange = async (call: Caller, row: Row) => {
        if (row.authorId !== call.userId && !(await ctx.can(call, "notes:manageAll"))) throw new OperationError(403, "only the author can change this note");
      };
      const changed = (call: Caller, target: string) => ctx.emit(call, "changed", { target });
      const facts = (r: Row) => ({
        orgId: r.orgId,
        noteId: r.id,
        target: r.target,
        targetType: parseRef(r.target)?.type ?? "",
        visibility: r.visibility as "staff" | "client",
        status: r.status,
        authorId: r.authorId ?? 0,
        text: r.text ?? "",
        at: r.updatedAt,
      });
      const self = () => (ctx.use as unknown as (c: typeof notesContract) => Client<typeof notesContract>)(notesContract);
      const NOTE_FIELDS = [
        { path: "target", label: L("The record", "Záznam"), kind: "ref" as const },
        { path: "targetType", label: L("Kind of record", "Druh záznamu") },
        {
          path: "visibility",
          label: L("Who it's for", "Pro koho"),
          choices: [
            { value: "staff", label: L("Colleagues", "Kolegové") },
            { value: "client", label: L("The client", "Klient") },
          ],
        },
        {
          path: "status",
          label: L("Status", "Stav"),
          choices: [
            { value: "draft", label: L("Draft", "Koncept") },
            { value: "final", label: L("Final", "Finální") },
          ],
        },
        { path: "authorId", label: L("Author", "Autor"), kind: "person" as const },
        { path: "text", label: L("Text", "Text") },
      ];
      const automation = defineAutomation<Caller>({
        contract: notesContract,
        triggers: {
          added: { label: L("A note is written (shared)", "Vznikne poznámka (sdílená)"), fields: NOTE_FIELDS, idFrom: ["noteId"] },
          finalized: { label: L("A note is finished (final)", "Poznámka je hotová (finální)"), fields: NOTE_FIELDS, idFrom: ["noteId"] },
        },
        actions: {
          add: {
            label: L("Add a note to a record", "Přidat poznámku k záznamu"),
            params: [
              { key: "target", label: L("Record", "Záznam"), kind: "ref", required: true },
              { key: "text", label: L("Text", "Text"), kind: "longText", required: true },
              {
                key: "visibility",
                label: L("For", "Pro"),
                kind: "choice",
                choices: [
                  { value: "staff", label: L("Staff", "Tým") },
                  { value: "client", label: L("The client too", "I klienta") },
                ],
              },
              {
                key: "status",
                label: L("Status", "Stav"),
                kind: "choice",
                choices: [
                  { value: "final", label: L("Final", "Finální") },
                  { value: "draft", label: L("Draft", "Koncept") },
                ],
              },
            ],
            returns: [{ path: "noteId", label: L("The note", "Poznámka"), kind: "number" }],
            run: async (call, p) => {
              const note = await self().commands.add(call, {
                target: String(p.target),
                text: String(p.text).slice(0, 20_000),
                visibility: p.visibility === "client" ? "client" : "staff",
                status: p.status === "draft" ? "draft" : "final",
              });
              return { noteId: note.id };
            },
          },
        },
      });

      ctx.privacy.handle("client", {
        export: (call, clientId) => {
          const rows = db
            .select()
            .from(notesNote)
            .where(eq(notesNote.target, `${clientTarget}:${clientId}`))
            .all();
          const visible = rows.filter((r) => r.visibility !== "private");
          // Private notes can only be read by their author; the export says they exist and the author must release them.
          const own = call.vault
            ? rows
                .filter((r) => r.visibility === "private" && r.authorId === call.userId)
                .map((r) => ({ ...toDto(r, call.vault!.decryptString(CONTEXT, r.ciphertext!)) }))
            : [];
          const lockedPrivate = rows.filter((r) => r.visibility === "private" && !own.some((o) => o.id === r.id));
          // Whom to ask to release theirs.
          const by = new Map<number, number>();
          for (const r of lockedPrivate) if (r.authorId !== null) by.set(r.authorId, (by.get(r.authorId) ?? 0) + 1);
          return rows.length
            ? {
                notes: [...visible.map(shared), ...own],
                privateNotesOtherAuthors: lockedPrivate.length,
                privateNotesBy: [...by].map(([authorId, count]) => ({ authorId, count })),
              }
            : undefined;
        },
        erase: (call, clientId, { terms }) => {
          const target = `${clientTarget}:${clientId}`;
          const removed = db.delete(notesNote).where(eq(notesNote.target, target)).run().changes;
          // Notes about others may still name them.
          const review = terms.length
            ? db
                .select()
                .from(notesNote)
                .where(and(eq(notesNote.orgId, orgOf(call)), ne(notesNote.visibility, "private")))
                .all()
                .flatMap((r) => {
                  const excerpt = mentions(r.text, terms);
                  return excerpt ? [{ what: `Note on ${r.target}`, ref: r.target, excerpt }] : [];
                })
            : [];
          return { removed, ...(review.length ? { review } : {}) };
        },
      });
      ctx.privacy.handle("user", {
        export: (call, userId) => {
          const rows = db.select().from(notesNote).where(eq(notesNote.authorId, userId)).all();
          if (!rows.length) return undefined;
          // Their private notes are readable only when they ask for this themselves, unlocked.
          const vault = call.userId === userId ? call.vault : undefined;
          return {
            notesWritten: rows.length,
            private: rows.filter((r) => r.visibility === "private").length,
            ...(vault
              ? {
                  privateNotes: rows
                    .filter((r) => r.visibility === "private")
                    .map((r) => ({ target: r.target, createdAt: iso(r.createdAt), text: vault.decryptString(CONTEXT, r.ciphertext!) })),
                }
              : {}),
          };
        },
        // Private notes are unreadable without the author: they go. Shared ones stay with the record, without the author.
        erase: (_call, userId) => {
          const removed = db
            .delete(notesNote)
            .where(and(eq(notesNote.authorId, userId), eq(notesNote.visibility, "private")))
            .run().changes;
          const anonymized = db.update(notesNote).set({ authorId: null, authorShown: false }).where(eq(notesNote.authorId, userId)).run().changes;
          return { removed, anonymized };
        },
      });

      return {
        queries: {
          list: async (call, { target }) => {
            await requireAccess(call, target, "read");
            return db
              .select()
              .from(notesNote)
              .where(and(eq(notesNote.orgId, orgOf(call)), eq(notesNote.target, target)))
              .all()
              .filter((r) => r.visibility !== "private" || r.authorId === call.userId)
              .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id)
              .map(shared);
          },
          privateTexts: (call: CallContext, { ids }) =>
            ids.length
              ? db
                  .select()
                  .from(notesNote)
                  .where(and(inArray(notesNote.id, ids), eq(notesNote.authorId, call.userId), eq(notesNote.visibility, "private")))
                  .all()
                  .map((r) => ({ id: r.id, text: call.vault.decryptString(CONTEXT, r.ciphertext!) }))
              : [],
          automation: automation.catalog,
          portal: (call, { subject, language }) =>
            db
              .select()
              .from(notesNote)
              .where(and(eq(notesNote.orgId, orgOf(call)), eq(notesNote.target, subject), eq(notesNote.visibility, "client"), eq(notesNote.status, "final")))
              .orderBy(desc(notesNote.updatedAt))
              .limit(50)
              .all()
              .map((r) => {
                const text = r.text ?? "";
                const first = text.split("\n").find((l) => l.trim()) ?? "";
                return {
                  id: String(r.id),
                  section: "notes",
                  sectionLabel: language === "cs" ? "Poznámky pro vás" : "Notes for you",
                  title: first.length > 80 ? `${first.slice(0, 77)}…` : first,
                  body: text,
                  date: iso(r.sentAt ?? r.updatedAt),
                };
              }),
          context: async (call, { refs = [], language }) => {
            const items = [];
            for (const target of new Set(refs)) {
              if (!(await allowed(call, target, "read"))) continue;
              const rows = db
                .select()
                .from(notesNote)
                .where(and(eq(notesNote.orgId, orgOf(call)), eq(notesNote.target, target), ne(notesNote.visibility, "private")))
                .orderBy(desc(notesNote.createdAt), desc(notesNote.id))
                .limit(options.contextNotes ?? 5)
                .all();
              if (!rows.length) continue;
              const text = rows
                .map((r) => `${iso(r.createdAt).slice(0, 10)}${r.status === "draft" ? " (draft)" : ""}: ${(r.text ?? "").slice(0, 800)}`)
                .join("\n");
              items.push({ ref: target, title: language === "cs" ? "Poznámky" : "Notes", facts: {}, text, link: null });
            }
            return items;
          },
          summaries: async (call, { targets }) => {
            const unique = [...new Set(targets)];
            const readable: string[] = [];
            for (const t of unique) if (await allowed(call, t, "read")) readable.push(t);
            const rows = readable.length
              ? db
                  .select()
                  .from(notesNote)
                  .where(and(eq(notesNote.orgId, orgOf(call)), inArray(notesNote.target, readable)))
                  .all()
              : [];
            return readable.map((t): TargetSummary => {
              const mine = rows.filter((r) => r.target === t && (r.visibility !== "private" || r.authorId === call.userId));
              return {
                target: t,
                drafts: mine.filter((r) => r.status === "draft").length,
                final: mine.filter((r) => r.status === "final").length,
                unsent: mine.filter((r) => r.visibility === "client" && r.status === "final" && r.sentAt === null).length,
                sent: mine.filter((r) => r.sentAt !== null).length,
              };
            });
          },
        },
        commands: {
          add: async (call, { target, visibility, status, text, authorShown, snippetIds }) => {
            await requireAccess(call, target, "write");
            const t = now();
            const row = db
              .insert(notesNote)
              .values({
                orgId: orgOf(call),
                target,
                authorId: call.userId,
                visibility,
                status: status ?? "final",
                authorShown: authorShown ?? true,
                text,
                snippetIds: JSON.stringify(snippetIds ?? []),
                createdAt: t,
                updatedAt: t,
              })
              .returning()
              .get();
            await changed(call, target);
            await ctx.emit(call, "added", facts(row));
            if (row.status === "final") await ctx.emit(call, "finalized", facts(row));
            return shared(row);
          },
          addPrivate: async (call: CallContext, { target, text }) => {
            await requireAccess(call, target, "write");
            const t = now();
            const row = db
              .insert(notesNote)
              .values({
                orgId: orgOf(call),
                target,
                authorId: call.userId,
                visibility: "private",
                status: "final",
                authorShown: false,
                ciphertext: call.vault.encryptString(CONTEXT, text),
                createdAt: t,
                updatedAt: t,
              })
              .returning()
              .get();
            await changed(call, target);
            return toDto(row, text);
          },
          update: async (call, { id, text, status, visibility, authorShown, snippetIds }) => {
            const row = await noteFor(call, id);
            if (row.visibility === "private") throw new OperationError(400, "private notes stay private; change their text with setPrivateText");
            await mayChange(call, row);
            if (row.sentAt !== null && (text !== undefined || status === "draft")) throw new OperationError(409, "this note was already sent to the client");
            const updated = db
              .update(notesNote)
              .set({
                ...(text === undefined ? {} : { text }),
                ...(status ? { status } : {}),
                ...(visibility ? { visibility } : {}),
                ...(authorShown === undefined ? {} : { authorShown }),
                ...(snippetIds ? { snippetIds: JSON.stringify(snippetIds) } : {}),
                updatedAt: now(),
              })
              .where(eq(notesNote.id, id))
              .returning()
              .get();
            await changed(call, row.target);
            if (row.status === "draft" && updated.status === "final") await ctx.emit(call, "finalized", facts(updated));
            return shared(updated);
          },
          setPrivateText: async (call: CallContext, { id, text }) => {
            const row = await noteFor(call, id);
            if (row.visibility !== "private") throw new OperationError(400, "not a private note");
            const updated = db
              .update(notesNote)
              .set({ ciphertext: call.vault.encryptString(CONTEXT, text), updatedAt: now() })
              .where(eq(notesNote.id, id))
              .returning()
              .get();
            await changed(call, row.target);
            return toDto(updated, text);
          },
          remove: async (call, { id }) => {
            const row = await noteFor(call, id);
            await mayChange(call, row);
            db.delete(notesNote).where(eq(notesNote.id, id)).run();
            await changed(call, row.target);
            return { removed: true };
          },
          automate: automation.automate,
          markSent: async (call, { id }) => {
            const row = await noteFor(call, id);
            if (row.visibility !== "client" || row.status !== "final") throw new OperationError(409, "only final notes meant for the client can be sent");
            const updated = db.update(notesNote).set({ sentAt: now() }).where(eq(notesNote.id, id)).returning().get();
            await changed(call, row.target);
            return shared(updated);
          },
        },
      };
    },
  });
}
