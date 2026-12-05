import { AiTimeoutError, AiUnavailableError, createAssistant, type Provider, type Task, type UsageEvent } from "@hakeee/ai";
import { OperationError, type AnyContract } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { isoOrNull, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { and, eq, gte } from "drizzle-orm";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { KnowledgeInput, Passage } from "@hakeee/module-kit/knowledge";
import { aiContract, draftInput, type Source } from "./contract.js";
import * as schema from "./schema.js";

const { aiSetting, aiUsage } = schema;

export interface AiOptions extends ModuleOptions {
  /** In order of preference; cloud ones are used only in orgs that allowed them. */
  providers: readonly Provider[];
  tasks: Readonly<Record<string, Task & { label: string }>>;
  timeoutMs?: number;
  /**
   * Knowledge sources: contracts with a `knowledge` query (`snippetsContract`).
   * Drafts may draw on them and `ask` answers from them, always as the caller.
   */
  knowledge?: readonly AnyContract[];
  /** Overrides for the built-in task that answers questions (its instructions, length). */
  answerTask?: Partial<Task>;
  /**
   * When the knowledge base has nothing on a question: `general` (default)
   * answers from the model's general knowledge, marked as such; `none` says
   * there's nothing and asks no model.
   */
  answerFallback?: "general" | "none";
  /** Overrides for the built-in task that answers without the knowledge base. */
  generalTask?: Partial<Task>;
}

/**
 * Answers from the passages first, citing them; what they don't cover comes
 * last, after "In general:", without citations, so the person can tell the
 * team's own pages from the model's general knowledge.
 */
export const ANSWER_TASK: Task = {
  id: "knowledge-answer",
  system: {
    en: "You answer a team's questions. Use the numbered passages from their own knowledge base first and cite them like [1]; never cite a passage for something it doesn't say. If the passages don't fully answer the question, add what you know generally in a last, separate paragraph that starts with \"In general:\" and has no citations. Be concise; lists are fine.",
    cs: "Odpovídáš týmu na otázky. Nejdřív použij očíslované úryvky z jeho vlastní znalostní báze a odkazuj na ně jako [1]; nikdy necituj úryvek pro něco, co v něm není. Když úryvky otázku úplně nepokrývají, doplň obecné znalosti v posledním samostatném odstavci, který začíná „Obecně:“ a nemá odkazy. Piš stručně, klidně v bodech.",
  },
  temperature: 0.2,
  maxChars: 4000,
};

/** Answers from general knowledge when the knowledge base has nothing on the question. */
export const GENERAL_TASK: Task = {
  id: "general-answer",
  system: {
    en: "You answer a team's question from general knowledge: their own knowledge base has nothing on it. Be brief and practical. If you're unsure or it depends on their situation, say so.",
    cs: "Odpovídáš týmu na otázku z obecných znalostí: jeho vlastní znalostní báze o ní nic nemá. Piš stručně a prakticky. Když si nejsi jistý nebo to záleží na jejich situaci, řekni to.",
  },
  temperature: 0.3,
  maxChars: 4000,
};

const toSource = (p: Passage): Source => ({ ref: p.ref, title: p.title, heading: p.heading, link: p.link ?? null });

export function createAiServer(options: AiOptions) {
  const { orgOf, now } = resolveOptions(options);
  const sources = options.knowledge ?? [];
  for (const c of sources) if (!("knowledge" in ((c as { queries?: object }).queries ?? {}))) throw new Error(`knowledge source "${c.id}" has no knowledge query`);
  const answerTask = { ...ANSWER_TASK, ...options.answerTask };
  const generalTask = { ...GENERAL_TASK, ...options.generalTask };
  return defineServerModule({
    contract: aiContract,
    requires: sources,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const record = (e: UsageEvent) =>
        db.insert(aiUsage)
          .values({
            orgId: Number(e.context?.org ?? 0),
            userId: e.context?.user === undefined ? null : Number(e.context.user),
            task: e.task,
            provider: e.provider,
            model: e.model,
            kind: e.kind,
            ms: e.ms,
            inputChars: e.inputChars,
            outputChars: e.outputChars,
            ok: e.ok,
            error: e.error ?? null,
            createdAt: now(),
          })
          .run();
      const assistant = createAssistant({ providers: options.providers, timeoutMs: options.timeoutMs, onUsage: record });

      const settingsOf = (orgId: number) => {
        const row = db.select().from(aiSetting).where(eq(aiSetting.orgId, orgId)).get();
        return { enabled: row?.enabled ?? true, allowCloud: row?.allowCloud ?? false, consentBy: row?.consentBy ?? null, consentAt: isoOrNull(row?.consentAt), consentText: row?.consentText ?? null };
      };
      const taskOf = (key: string) => {
        const t = options.tasks[key];
        if (!t) throw new OperationError(400, `unknown AI task "${key}"`);
        return t;
      };
      const prepare = (call: Caller, task: string | Task) => {
        const orgId = orgOf(call);
        const s = settingsOf(orgId);
        if (!s.enabled) throw new OperationError(409, "AI is switched off for this organization");
        return { t: typeof task === "string" ? taskOf(task) : task, orgId, allowCloud: s.allowCloud, context: { org: orgId, user: call.userId } };
      };
      /** The best passages from every source, as the caller; a failing source is left out. */
      const gather = async (call: Caller, input: Omit<KnowledgeInput, "limit">, limit = 6): Promise<Passage[]> => {
        if (!sources.length) return [];
        const use = ctx.use as unknown as (c: AnyContract) => { queries: { knowledge(call: Caller, input: KnowledgeInput): Promise<Passage[]> } };
        const lists = await Promise.all(sources.map((c) => use(c).queries.knowledge(call, { ...input, limit }).catch(() => [] as Passage[])));
        return lists
          .flat()
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);
      };
      /** A draft's knowledge: searched for its query, else its instruction and facts. */
      const knowledgeFor = (call: Caller, input: typeof draftInput._output) => {
        if (!input.knowledge) return Promise.resolve([]);
        const { query, tags, refs } = input.knowledge;
        const text = query?.trim() || [input.instruction, ...Object.values(input.facts ?? {})].filter((v) => v !== null && v !== undefined).join(" ");
        return gather(call, { query: text, language: input.language, ...(tags ? { tags } : {}), ...(refs ? { refs } : {}) });
      };
      const asOperationError = (error: unknown) =>
        error instanceof AiUnavailableError ? new OperationError(503, error.message) : error instanceof AiTimeoutError ? new OperationError(504, error.message) : error;
      const manager = async (call: Caller) => {
        if (!(await ctx.can(call, "ai:manage"))) throw new OperationError(403, "changing AI settings needs ai:manage");
      };

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select({ id: aiUsage.id }).from(aiUsage).where(eq(aiUsage.userId, userId)).all().length;
          return n ? { aiDrafts: n } : undefined;
        },
        erase: (_call, userId) => ({ anonymized: db.update(aiUsage).set({ userId: null }).where(eq(aiUsage.userId, userId)).run().changes }),
      });

      ctx.routes((app) => {
        app.post("/stream", async (request, reply) => {
          const call = ctx.requireCall(request, reply);
          if (!call) return;
          if (!(await ctx.can(call, "ai:draft"))) return reply.code(403).send({ error: "not allowed" });
          const parsed = draftInput.safeParse(request.body);
          if (!parsed.success) return reply.code(400).send({ error: "invalid input" });
          try {
            const { t, allowCloud, context } = prepare(call, parsed.data.task);
            if (!assistant.providerFor({ allowCloud })) throw new AiUnavailableError();
            const knowledge = await knowledgeFor(call, parsed.data);
            const stream = assistant.stream(t, { ...parsed.data, knowledge }, { allowCloud, context });
            return reply
              .type("text/plain; charset=utf-8")
              .header("cache-control", "no-store")
              .header("x-ai-sources", encodeURIComponent(JSON.stringify(knowledge.map(toSource))))
              .send(Readable.from(stream));
          } catch (error) {
            const e = asOperationError(error);
            if (e instanceof OperationError) return reply.code(e.status).send({ error: e.message });
            throw e;
          }
        });
      });

      return {
        queries: {
          status: (call) => {
            const s = settingsOf(orgOf(call));
            return { enabled: s.enabled, allowCloud: s.allowCloud, provider: s.enabled ? assistant.providerFor({ allowCloud: s.allowCloud }) : null, tasks: Object.entries(options.tasks).map(([key, t]) => ({ key, label: t.label })), knowledge: sources.length > 0 };
          },
          settings: (call) => settingsOf(orgOf(call)),
          usage: async (call, { days = 30 }) => {
            await manager(call);
            const rows = db.select().from(aiUsage).where(and(eq(aiUsage.orgId, orgOf(call)), gte(aiUsage.createdAt, now() - days * 86_400_000))).all();
            const groups = new Map<string, typeof rows>();
            for (const r of rows) groups.set(`${r.task}|${r.provider}|${r.kind}`, [...(groups.get(`${r.task}|${r.provider}|${r.kind}`) ?? []), r]);
            return [...groups.values()].map((g) => ({
              task: g[0]!.task,
              provider: g[0]!.provider,
              kind: g[0]!.kind,
              calls: g.length,
              failed: g.filter((r) => !r.ok).length,
              avgMs: Math.round(g.reduce((s, r) => s + r.ms, 0) / g.length),
              inputChars: g.reduce((s, r) => s + r.inputChars, 0),
              outputChars: g.reduce((s, r) => s + r.outputChars, 0),
            }));
          },
        },
        commands: {
          draft: async (call, input) => {
            const { t, allowCloud, context } = prepare(call, input.task);
            const knowledge = await knowledgeFor(call, input);
            try {
              const d = await assistant.draft(t, { ...input, knowledge }, { allowCloud, context });
              return { text: d.text, provider: d.provider, model: d.model, kind: d.kind, ms: d.ms, sources: knowledge.map(toSource) };
            } catch (error) {
              throw asOperationError(error);
            }
          },
          ask: async (call, { question, language, tags, refs }) => {
            const knowledge = await gather(call, { query: question, language, ...(tags ? { tags } : {}), ...(refs ? { refs } : {}) });
            const general = !knowledge.length;
            // Nothing on it and the app wants pages only: say so without asking a model.
            if (general && options.answerFallback === "none") return { text: "", sources: [], general, provider: null, model: null, kind: null, ms: 0 };
            const { t, allowCloud, context } = prepare(call, general ? generalTask : answerTask);
            try {
              const d = await assistant.draft(t, { language, instruction: question, knowledge }, { allowCloud, context });
              return { text: d.text, provider: d.provider, model: d.model, kind: d.kind, ms: d.ms, sources: knowledge.map(toSource), general };
            } catch (error) {
              throw asOperationError(error);
            }
          },
          saveSettings: async (call, { enabled, allowCloud, consentText }) => {
            await manager(call);
            const orgId = orgOf(call);
            const before = settingsOf(orgId);
            if (allowCloud && !before.allowCloud && !consentText?.trim()) throw new OperationError(400, "allowing a cloud model needs the consent text that was agreed to");
            // Consent is recorded when it's given, and cleared when it's withdrawn.
            const consent = allowCloud ? (before.allowCloud ? {} : { consentBy: call.userId, consentAt: now(), consentText: consentText!.trim() }) : { consentBy: null, consentAt: null, consentText: null };
            db.insert(aiSetting)
              .values({ orgId, enabled, allowCloud, ...consent })
              .onConflictDoUpdate({ target: aiSetting.orgId, set: { enabled, allowCloud, ...consent } })
              .run();
            return settingsOf(orgId);
          },
        },
      };
    },
  });
}
