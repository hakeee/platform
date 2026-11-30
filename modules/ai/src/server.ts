import { AiTimeoutError, AiUnavailableError, createAssistant, type Provider, type Task, type UsageEvent } from "@hakeee/ai";
import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { isoOrNull, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { and, eq, gte } from "drizzle-orm";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { aiContract, draftInput } from "./contract.js";
import * as schema from "./schema.js";

const { aiSetting, aiUsage } = schema;

export interface AiOptions extends ModuleOptions {
  /** In order of preference; cloud ones are used only in orgs that allowed them. */
  providers: readonly Provider[];
  tasks: Readonly<Record<string, Task & { label: string }>>;
  timeoutMs?: number;
}

export function createAiServer(options: AiOptions) {
  const { orgOf, now } = resolveOptions(options);
  return defineServerModule({
    contract: aiContract,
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
      const prepare = (call: Caller, task: string) => {
        const orgId = orgOf(call);
        const s = settingsOf(orgId);
        if (!s.enabled) throw new OperationError(409, "AI is switched off for this organization");
        return { t: taskOf(task), orgId, allowCloud: s.allowCloud, context: { org: orgId, user: call.userId } };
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
            const stream = assistant.stream(t, parsed.data, { allowCloud, context });
            return reply.type("text/plain; charset=utf-8").header("cache-control", "no-store").send(Readable.from(stream));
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
            return { enabled: s.enabled, allowCloud: s.allowCloud, provider: s.enabled ? assistant.providerFor({ allowCloud: s.allowCloud }) : null, tasks: Object.entries(options.tasks).map(([key, t]) => ({ key, label: t.label })) };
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
            try {
              const d = await assistant.draft(t, input, { allowCloud, context });
              return { text: d.text, provider: d.provider, model: d.model, kind: d.kind, ms: d.ms };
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
