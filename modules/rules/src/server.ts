import { OperationError, type AnyContract } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, json, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { and, desc, eq } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { rulesContract, type Condition, type Rule, type RuleAction } from "./contract.js";
import * as schema from "./schema.js";

const { rulesRule, rulesRun } = schema;
type Row = typeof rulesRule.$inferSelect;

export interface TriggerDef<P = any> {
  label: string;
  contract: AnyContract;
  event: string;
  /** Fields of the payload rules may test, for the editor. */
  fields?: readonly string[];
  /** The org the event happened in. Default: the org of the call that emitted it. */
  orgOf?: (payload: P) => number;
  /** A stable id per event occurrence, so a rule runs once per event even if it's delivered twice. */
  eventId: (payload: P) => string;
}

export interface ActionDef {
  label: string;
  params?: readonly string[];
  /** Runs as the org's service actor; throw to fail the run. */
  run: (actor: Caller, params: Readonly<Record<string, unknown>>, payload: unknown, context: { orgId: number; ruleId: number }) => Promise<void> | void;
}

export interface RulesOptions extends ModuleOptions {
  triggers: Readonly<Record<string, TriggerDef>>;
  actions: Readonly<Record<string, ActionDef>>;
  /** The account rules act as in an org (like booking's act-as admin): its IAM decides what actions may do. */
  actorOf: (orgId: number) => Caller | null | Promise<Caller | null>;
  /** Failures in a row before a rule switches off. Default 3. */
  maxFailures?: number;
  /** Told when a rule switches itself off (e.g. email the org's owner). */
  onDisabled?: (rule: Rule, orgId: number, error: string) => void | Promise<void>;
}

const at = (payload: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), payload);

/** Whether every condition holds for the payload. */
export function matches(conditions: readonly Condition[], payload: unknown): boolean {
  return conditions.every((c) => {
    const v = at(payload, c.path);
    switch (c.op) {
      case "exists":
        return v !== undefined && v !== null && v !== "";
      case "eq":
        return v === c.value;
      case "neq":
        return v !== c.value;
      case "in":
        return Array.isArray(c.value) && (c.value as unknown[]).includes(v);
      case "contains":
        return Array.isArray(v) ? v.includes(c.value) : typeof v === "string" && typeof c.value === "string" && v.toLowerCase().includes(c.value.toLowerCase());
      case "startsWith":
        return typeof v === "string" && typeof c.value === "string" && v.startsWith(c.value);
    }
  });
}

/** `{path}` placeholders in string params, filled from the payload. */
export function fill(params: Readonly<Record<string, unknown>>, payload: unknown): Record<string, unknown> {
  const sub = (v: unknown): unknown =>
    typeof v === "string" ? v.replace(/\{([\w.]+)\}/g, (whole, path: string) => String(at(payload, path) ?? whole)) : Array.isArray(v) ? v.map(sub) : v;
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, sub(v)]));
}

export function createRulesServer(options: RulesOptions) {
  const { orgOf, now } = resolveOptions(options);
  const maxFailures = options.maxFailures ?? 3;
  const contracts = [...new Set(Object.values(options.triggers).map((t) => t.contract))];

  return defineServerModule({
    contract: rulesContract,
    requires: contracts as unknown as readonly [],
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const toDto = (r: Row): Rule => ({
        id: r.id,
        name: r.name,
        enabled: r.enabled,
        trigger: r.trigger,
        conditions: json(r.conditions, []),
        actions: json(r.actions, []),
        failures: r.failures,
        createdBy: r.createdBy,
        updatedAt: iso(r.updatedAt),
      });
      const ruleFor = (call: Caller, id: number) => {
        const r = db
          .select()
          .from(rulesRule)
          .where(and(eq(rulesRule.id, id), eq(rulesRule.orgId, orgOf(call))))
          .get();
        if (!r) throw new OperationError(404, "no such rule");
        return r;
      };
      const validate = (trigger: string, actions: readonly RuleAction[]) => {
        if (!options.triggers[trigger]) throw new OperationError(400, `unknown trigger "${trigger}"`);
        for (const a of actions) if (!options.actions[a.type]) throw new OperationError(400, `unknown action "${a.type}"`);
      };

      const run = async (key: string, call: Caller, payload: unknown) => {
        const trigger = options.triggers[key]!;
        const orgId = trigger.orgOf ? trigger.orgOf(payload) : orgOf(call);
        const eventId = trigger.eventId(payload);
        const rules = db
          .select()
          .from(rulesRule)
          .where(and(eq(rulesRule.orgId, orgId), eq(rulesRule.trigger, key), eq(rulesRule.enabled, true)))
          .all();
        if (!rules.length) return;
        const actor = await options.actorOf(orgId);
        for (const rule of rules) {
          const rule0 = toDto(rule);
          // Once per event: the unique (rule, event) row claims it before anything runs.
          const claimed = db
            .insert(rulesRun)
            .values({ ruleId: rule.id, orgId, eventId, status: "skipped", createdAt: now() })
            .onConflictDoNothing()
            .returning()
            .get();
          if (!claimed) continue;
          if (!matches(rule0.conditions, payload)) continue;
          try {
            if (!actor) throw new Error("this org has no account for automation to act as");
            for (const a of rule0.actions) await options.actions[a.type]!.run(actor, fill(a.params, payload), payload, { orgId, ruleId: rule.id });
            db.update(rulesRun).set({ status: "ok" }).where(eq(rulesRun.id, claimed.id)).run();
            if (rule.failures) db.update(rulesRule).set({ failures: 0 }).where(eq(rulesRule.id, rule.id)).run();
          } catch (error) {
            const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
            db.update(rulesRun).set({ status: "failed", error: message }).where(eq(rulesRun.id, claimed.id)).run();
            const failures = rule.failures + 1;
            const disable = failures >= maxFailures;
            db.update(rulesRule)
              .set({ failures, ...(disable ? { enabled: false } : {}) })
              .where(eq(rulesRule.id, rule.id))
              .run();
            if (disable) await options.onDisabled?.({ ...rule0, failures, enabled: false }, orgId, message);
          }
        }
      };

      for (const [key, t] of Object.entries(options.triggers)) {
        // Trigger contracts are the app's choice, so `requires` is only known at runtime.
        (ctx.on as (c: AnyContract, e: string, h: (call: Caller, p: unknown) => Promise<void>) => void)(t.contract, t.event, (call, payload) =>
          run(key, call, payload),
        );
      }

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select({ id: rulesRule.id }).from(rulesRule).where(eq(rulesRule.createdBy, userId)).all().length;
          return n ? { rulesCreated: n } : undefined;
        },
        erase: (_call, userId) => ({ anonymized: db.update(rulesRule).set({ createdBy: null }).where(eq(rulesRule.createdBy, userId)).run().changes }),
      });

      return {
        queries: {
          catalog: () => ({
            triggers: Object.entries(options.triggers).map(([key, t]) => ({ key, label: t.label, fields: [...(t.fields ?? [])] })),
            actions: Object.entries(options.actions).map(([key, a]) => ({ key, label: a.label, params: [...(a.params ?? [])] })),
          }),
          list: (call) =>
            db
              .select()
              .from(rulesRule)
              .where(eq(rulesRule.orgId, orgOf(call)))
              .all()
              .map(toDto),
          runs: (call, { ruleId, limit = 100 }) => {
            ruleFor(call, ruleId);
            return db
              .select()
              .from(rulesRun)
              .where(eq(rulesRun.ruleId, ruleId))
              .orderBy(desc(rulesRun.id))
              .limit(limit)
              .all()
              .map((r) => ({ id: r.id, ruleId: r.ruleId, eventId: r.eventId, status: r.status, error: r.error, createdAt: iso(r.createdAt) }));
          },
        },
        commands: {
          save: async (call, { id, name, trigger, conditions, actions }) => {
            validate(trigger, actions);
            const values = { name, trigger, conditions: JSON.stringify(conditions), actions: JSON.stringify(actions), updatedAt: now() };
            const row =
              id === undefined
                ? db
                    .insert(rulesRule)
                    .values({ orgId: orgOf(call), createdBy: call.userId, createdAt: now(), ...values })
                    .returning()
                    .get()
                : (ruleFor(call, id), db.update(rulesRule).set(values).where(eq(rulesRule.id, id)).returning().get());
            await ctx.emit(call, "changed", {});
            return toDto(row);
          },
          setEnabled: async (call, { id, enabled }) => {
            ruleFor(call, id);
            const row = db
              .update(rulesRule)
              .set({ enabled, ...(enabled ? { failures: 0 } : {}), updatedAt: now() })
              .where(eq(rulesRule.id, id))
              .returning()
              .get();
            await ctx.emit(call, "changed", {});
            return toDto(row);
          },
          remove: async (call, { id }) => {
            ruleFor(call, id);
            db.delete(rulesRule).where(eq(rulesRule.id, id)).run();
            await ctx.emit(call, "changed", {});
            return { removed: true };
          },
        },
      };
    },
  });
}
