import { OperationError, type AnyContract, type Client } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, json, parseRef, resolveOptions, type ModuleOptions, type RefAccess } from "@hakeee/module-kit";
import { defineAutomation, type Label } from "@hakeee/module-kit/automation";
import type { ContextItem } from "@hakeee/module-kit/knowledge";
import { and, asc, desc, eq, or } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { activityContract, type Comment, type FeedItem } from "./contract.js";
import * as schema from "./schema.js";

const { activityComment, activityEntry } = schema;
type CommentRow = typeof activityComment.$inferSelect;
const L = (en: string, cs: string): Label => ({ en, cs });

/** Another module's event shown in the feed of the record(s) it's about. */
export interface ActivitySource {
  contract: AnyContract;
  event: string;
  /** The record(s) the event is about (`p => p.target`); nothing to skip it. */
  target: (payload: never) => string | readonly string[] | null | undefined;
  /** What happened, as the feed says it ("Note added: …"). Keep it short. */
  text: (payload: never, language: string) => string;
  /** Who did it, when the payload says. */
  actor?: (payload: never) => number | null | undefined;
}

/** What a mention says, for the app to notify with (push's `notify`, an email). */
export interface Mention {
  userIds: number[];
  commentId: number;
  target: string;
  authorId: number;
  text: string;
}

export interface ActivityOptions extends ModuleOptions {
  /**
   * Who may read or comment on a record: usually "may this caller see that record", asked of the owning
   * module. Records of a type with no rule are refused. People are only notified of mentions on records
   * they may read.
   */
  access: Readonly<Record<string, RefAccess>>;
  /** Tells the people mentioned. Without it, mentions only raise the `mentioned` event (for rules). */
  notify?: (call: Caller, mention: Mention) => unknown | Promise<unknown>;
  /** Module events to keep in the records' feeds. */
  sources?: readonly ActivitySource[];
  /** Privacy: which target type is the client subject. Default `client`. */
  clientTarget?: string;
}

export function createActivityServer(options: ActivityOptions) {
  const { orgOf, now } = resolveOptions(options);
  const clientTarget = options.clientTarget ?? "client";
  const sources = options.sources ?? [];
  const sourceOf = new Map(sources.map((s) => [`${s.contract.id}.${s.event}`, s]));
  return defineServerModule({
    contract: activityContract,
    requires: [...new Set(sources.map((s) => s.contract))] as unknown as readonly [],
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const self = () => (ctx.use as unknown as (c: typeof activityContract) => Client<typeof activityContract>)(activityContract);

      const allowed = async (call: Pick<Caller, "userId" | "sessionId" | "orgId">, target: string, mode: "read" | "write") => {
        const r = parseRef(target);
        const rule = r && options.access[r.type];
        return !!rule && !!r && (await rule(call, r, mode));
      };
      const requireAccess = async (call: Caller, target: string, mode: "read" | "write") => {
        if (!(await allowed(call, target, mode))) throw new OperationError(404, "no such record");
      };
      const dto = (c: CommentRow): Comment => ({
        id: c.id,
        target: c.target,
        parentId: c.parentId,
        authorId: c.authorId,
        text: c.text,
        mentions: json(c.mentions, []),
        createdAt: iso(c.createdAt),
        editedAt: isoOrNull(c.editedAt),
      });
      const commentFor = (call: Caller, id: number) => {
        const c = db
          .select()
          .from(activityComment)
          .where(and(eq(activityComment.id, id), eq(activityComment.orgId, orgOf(call))))
          .get();
        if (!c) throw new OperationError(404, "no such comment");
        return c;
      };
      const changed = (call: Caller, target: string) => ctx.emit(call, "changed", { target });

      /** Tells the newly mentioned who may read the record (never the author), and says so to rules. */
      const mention = async (call: Caller, c: CommentRow, people: readonly number[]) => {
        const reach: number[] = [];
        for (const p of new Set(people)) {
          if (p === call.userId) continue;
          if (await allowed({ userId: p, sessionId: "activity", orgId: orgOf(call) }, c.target, "read")) reach.push(p);
        }
        for (const personId of reach)
          await ctx.emit(call, "mentioned", {
            orgId: c.orgId,
            commentId: c.id,
            target: c.target,
            personId,
            authorId: call.userId,
            text: c.text,
            at: c.createdAt,
          });
        if (reach.length && options.notify)
          await options.notify(call, { userIds: reach, commentId: c.id, target: c.target, authorId: call.userId, text: c.text });
        return reach;
      };

      // Other modules' events, kept on the records they're about.
      for (const s of sources)
        (ctx.on as unknown as (c: AnyContract, e: string, h: (call: Caller, p: Record<string, unknown>) => void) => void)(
          s.contract,
          s.event,
          (call, payload) => {
            const found = s.target(payload as never);
            const targets = (Array.isArray(found) ? found : found ? [found] : []).filter((t): t is string => typeof t === "string" && !!parseRef(t));
            if (!targets.length) return;
            const orgId = typeof payload.orgId === "number" ? payload.orgId : orgOf(call);
            const actor = s.actor?.(payload as never) ?? null;
            const at = now();
            for (const target of new Set(targets))
              db.insert(activityEntry)
                .values({ orgId, target, source: `${s.contract.id}.${s.event}`, payload: JSON.stringify(payload).slice(0, 20_000), actorId: actor, at })
                .run();
          },
        );

      const automation = defineAutomation<Caller>({
        contract: activityContract,
        triggers: {
          commented: {
            label: L("Someone comments on a record", "Někdo okomentuje záznam"),
            fields: [
              { path: "target", label: L("The record", "Záznam"), kind: "ref" },
              { path: "targetType", label: L("Kind of record", "Druh záznamu") },
              { path: "authorId", label: L("Author", "Autor"), kind: "person" },
              { path: "text", label: L("Comment", "Komentář") },
              { path: "mentions", label: L("People mentioned", "Zmínění lidé"), kind: "people" },
            ],
            idFrom: ["commentId"],
          },
          mentioned: {
            label: L("Someone is mentioned in a comment", "Někdo je zmíněn v komentáři"),
            fields: [
              { path: "personId", label: L("Who was mentioned", "Kdo byl zmíněn"), kind: "person" },
              { path: "target", label: L("The record", "Záznam"), kind: "ref" },
              { path: "authorId", label: L("Author", "Autor"), kind: "person" },
              { path: "text", label: L("Comment", "Komentář") },
            ],
            idFrom: ["commentId", "personId"],
          },
        },
        actions: {
          comment: {
            label: L("Comment on a record", "Okomentovat záznam"),
            params: [
              { key: "target", label: L("Record", "Záznam"), kind: "ref", required: true },
              { key: "text", label: L("Comment", "Komentář"), kind: "longText", required: true },
              { key: "mention", label: L("Mention", "Zmínit"), kind: "people" },
            ],
            returns: [{ path: "commentId", label: L("The comment", "Komentář"), kind: "number" }],
            run: async (call, p) => {
              const c = await self().commands.comment(call, {
                target: String(p.target),
                text: String(p.text).slice(0, 10_000),
                ...(p.mention ? { mentions: p.mention as number[] } : {}),
              });
              return { commentId: c.id };
            },
          },
        },
      });

      ctx.privacy.handle("client", {
        export: (_call, clientId) => {
          const rows = db
            .select()
            .from(activityComment)
            .where(eq(activityComment.target, `${clientTarget}:${clientId}`))
            .all();
          return rows.length ? { comments: rows.map(dto) } : undefined;
        },
        erase: (_call, clientId) => {
          const target = `${clientTarget}:${clientId}`;
          const removed = db.delete(activityComment).where(eq(activityComment.target, target)).run().changes;
          return { removed: removed + db.delete(activityEntry).where(eq(activityEntry.target, target)).run().changes };
        },
      });
      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const rows = db.select().from(activityComment).where(eq(activityComment.authorId, userId)).all();
          return rows.length ? { comments: rows.map((c) => ({ target: c.target, text: c.text, createdAt: iso(c.createdAt) })) } : undefined;
        },
        // The discussion stays with the record; who wrote it doesn't.
        erase: (_call, userId) => ({
          anonymized:
            db.update(activityComment).set({ authorId: null }).where(eq(activityComment.authorId, userId)).run().changes +
            db.update(activityEntry).set({ actorId: null }).where(eq(activityEntry.actorId, userId)).run().changes,
        }),
      });

      return {
        queries: {
          comments: async (call, { target }) => {
            await requireAccess(call, target, "read");
            const rows = db
              .select()
              .from(activityComment)
              .where(and(eq(activityComment.orgId, orgOf(call)), eq(activityComment.target, target)))
              .orderBy(asc(activityComment.createdAt), asc(activityComment.id))
              .all();
            // Each comment, then its replies.
            const out: CommentRow[] = [];
            for (const c of rows.filter((r) => r.parentId === null)) out.push(c, ...rows.filter((r) => r.parentId === c.id));
            return out.map(dto);
          },
          feed: async (call, { target, limit = 50, language = "en" }) => {
            await requireAccess(call, target, "read");
            const comments = db
              .select()
              .from(activityComment)
              .where(and(eq(activityComment.orgId, orgOf(call)), eq(activityComment.target, target)))
              .orderBy(desc(activityComment.createdAt))
              .limit(limit)
              .all()
              .filter((c) => c.parentId === null);
            const entries = db
              .select()
              .from(activityEntry)
              .where(and(eq(activityEntry.orgId, orgOf(call)), eq(activityEntry.target, target)))
              .orderBy(desc(activityEntry.at), desc(activityEntry.id))
              .limit(limit)
              .all();
            const items: (FeedItem & { ms: number; tie: number })[] = [
              ...comments.map((c) => ({ kind: "comment" as const, at: iso(c.createdAt), comment: dto(c), ms: c.createdAt, tie: c.id })),
              ...entries.flatMap((e) => {
                const s = sourceOf.get(e.source);
                if (!s) return [];
                let text: string;
                try {
                  text = s.text(json(e.payload, {}) as never, language);
                } catch {
                  return [];
                }
                return [{ kind: "event" as const, at: iso(e.at), id: e.id, source: e.source, text, actorId: e.actorId, ms: e.at, tie: e.id }];
              }),
            ];
            return items
              .sort((a, b) => b.ms - a.ms || b.tie - a.tie)
              .slice(0, limit)
              .map(({ ms: _ms, tie: _tie, ...item }) => item as FeedItem);
          },
          mentions: async (call, { limit = 20 }) => {
            const rows = db
              .select()
              .from(activityComment)
              .where(eq(activityComment.orgId, orgOf(call)))
              .orderBy(desc(activityComment.createdAt))
              .limit(500)
              .all()
              .filter((c) => json<number[]>(c.mentions, []).includes(call.userId));
            const out: Comment[] = [];
            for (const c of rows) {
              if (out.length >= limit) break;
              if (await allowed(call, c.target, "read")) out.push(dto(c));
            }
            return out;
          },
          context: async (call, { refs = [], language }) => {
            const items: ContextItem[] = [];
            for (const target of new Set(refs)) {
              if (!parseRef(target) || !(await allowed(call, target, "read"))) continue;
              const rows = db
                .select()
                .from(activityComment)
                .where(and(eq(activityComment.orgId, orgOf(call)), eq(activityComment.target, target)))
                .orderBy(desc(activityComment.createdAt))
                .limit(10)
                .all()
                .reverse();
              if (rows.length)
                items.push({
                  ref: target,
                  title: language === "cs" ? "Komentáře" : "Comments",
                  facts: {},
                  text: rows.map((c) => `${iso(c.createdAt).slice(0, 10)}: ${c.text.slice(0, 600)}`).join("\n"),
                  link: null,
                });
            }
            return items;
          },
          automation: automation.catalog,
        },
        commands: {
          comment: async (call, { target, text, parentId, mentions }) => {
            await requireAccess(call, target, "write");
            if (parentId !== undefined) {
              const parent = commentFor(call, parentId);
              if (parent.target !== target) throw new OperationError(400, "the reply is on another record");
              if (parent.parentId !== null) throw new OperationError(400, "replies have no replies: answer the comment");
            }
            const row = db
              .insert(activityComment)
              .values({ orgId: orgOf(call), target, parentId: parentId ?? null, authorId: call.userId, text, mentions: "[]", createdAt: now() })
              .returning()
              .get();
            const reached = await mention(call, row, mentions ?? []);
            const saved = db
              .update(activityComment)
              .set({ mentions: JSON.stringify(reached) })
              .where(eq(activityComment.id, row.id))
              .returning()
              .get();
            await ctx.emit(call, "commented", {
              orgId: row.orgId,
              commentId: row.id,
              target,
              targetType: parseRef(target)!.type,
              authorId: call.userId,
              text,
              mentions: reached,
              at: row.createdAt,
            });
            await changed(call, target);
            return dto(saved);
          },
          edit: async (call, { id, text, mentions }) => {
            const c = commentFor(call, id);
            if (c.authorId !== call.userId) throw new OperationError(403, "only the author can edit a comment");
            await requireAccess(call, c.target, "write");
            const before = json<number[]>(c.mentions, []);
            // Only people newly mentioned hear about it again.
            const added = await mention(
              call,
              { ...c, text },
              (mentions ?? before).filter((p) => !before.includes(p)),
            );
            const kept = (mentions ?? before).filter((p) => before.includes(p));
            const row = db
              .update(activityComment)
              .set({ text, mentions: JSON.stringify([...kept, ...added]), editedAt: now() })
              .where(eq(activityComment.id, id))
              .returning()
              .get();
            await changed(call, c.target);
            return dto(row);
          },
          remove: async (call, { id }) => {
            const c = commentFor(call, id);
            if (c.authorId !== call.userId && !(await ctx.can(call, "activity:manageAll")))
              throw new OperationError(403, "only the author can remove a comment");
            const removed = db
              .delete(activityComment)
              .where(and(eq(activityComment.orgId, c.orgId), or(eq(activityComment.id, id), eq(activityComment.parentId, id))))
              .run().changes;
            await changed(call, c.target);
            return { removed };
          },
          automate: automation.automate,
        },
      };
    },
  });
}
