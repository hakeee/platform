import { OperationError, type Client } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, json, parseRef, resolveOptions, type ModuleOptions, type RefAccess } from "@hakeee/module-kit";
import { defineAutomation, say, type Label } from "@hakeee/module-kit/automation";
import { answerText, checkAnswers, type Answers, type FormField } from "@hakeee/module-kit/forms";
import type { ContextItem } from "@hakeee/module-kit/knowledge";
import { and, eq, like } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { fieldsContract, type Definition, type Values } from "./contract.js";
import * as schema from "./schema.js";

const { fieldsDefinition, fieldsValue } = schema;
const L = (en: string, cs: string): Label => ({ en, cs });

export interface FieldType {
  /** The record type's name ("Client"). */
  label: Label;
  /** Who may read (and change) a record's values: usually "may this caller see that record". */
  access: RefAccess;
}

export interface FieldsOptions extends ModuleOptions {
  /** The kinds of record orgs may add fields to. */
  types: Readonly<Record<string, FieldType>>;
  /** Privacy: which type is the client subject. Default `client`. */
  clientTarget?: string;
}

export function createFieldsServer(options: FieldsOptions) {
  const { orgOf, now } = resolveOptions(options);
  const clientTarget = options.clientTarget ?? "client";
  return defineServerModule({
    contract: fieldsContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const self = () => (ctx.use as unknown as (c: typeof fieldsContract) => Client<typeof fieldsContract>)(fieldsContract);

      const fieldsOf = (orgId: number, type: string) =>
        json<FormField[]>(
          db
            .select()
            .from(fieldsDefinition)
            .where(and(eq(fieldsDefinition.orgId, orgId), eq(fieldsDefinition.type, type)))
            .get()?.fields,
          [],
        );
      const typeOf = (ref: string) => {
        const r = parseRef(ref);
        const type = r && options.types[r.type];
        if (!r || !type) throw new OperationError(400, `no custom fields on "${r?.type ?? ref}" records`);
        return { r, type };
      };
      const requireAccess = async (call: Caller, ref: string, mode: "read" | "write") => {
        const { r, type } = typeOf(ref);
        if (!(await type.access(call, r, mode))) throw new OperationError(404, "no such record");
        return r;
      };
      const stored = (orgId: number, ref: string) =>
        db
          .select()
          .from(fieldsValue)
          .where(and(eq(fieldsValue.orgId, orgId), eq(fieldsValue.ref, ref)))
          .get();
      const valuesOf = (orgId: number, ref: string): Values => {
        const fields = fieldsOf(orgId, parseRef(ref)!.type);
        const row = stored(orgId, ref);
        const all = json<Answers>(row?.values, {});
        // Only the fields defined now; a removed field's value waits in case it comes back.
        const values = Object.fromEntries(fields.filter((f) => all[f.key] !== undefined).map((f) => [f.key, all[f.key]!]));
        return { ref, fields, values, updatedAt: row ? iso(row.updatedAt) : null, updatedBy: row?.updatedBy ?? null };
      };
      const definition = (orgId: number, type: string, language: string): Definition => ({
        type,
        label: say(options.types[type]!.label, language),
        fields: fieldsOf(orgId, type),
      });

      const automation = defineAutomation<Caller>({
        contract: fieldsContract,
        triggers: {
          updated: {
            label: L("A record's custom fields change", "Změní se vlastní pole záznamu"),
            fields: [
              { path: "ref", label: L("The record", "Záznam"), kind: "ref" },
              {
                path: "type",
                label: L("Kind of record", "Druh záznamu"),
                choices: Object.entries(options.types).map(([value, t]) => ({ value, label: t.label })),
              },
              { path: "changed", label: L("Fields changed (keys)", "Změněná pole (klíče)") },
              { path: "by", label: L("Changed by", "Změnil(a)"), kind: "person" },
            ],
            idFrom: ["ref", "at"],
          },
        },
        actions: {
          set: {
            label: L("Set a custom field", "Nastavit vlastní pole"),
            params: [
              { key: "record", label: L("Record", "Záznam"), kind: "ref", required: true },
              { key: "field", label: L("Field (its key or question)", "Pole (klíč nebo otázka)"), kind: "text", required: true },
              { key: "value", label: L("Value", "Hodnota"), kind: "text", required: true },
            ],
            run: async (call, p) => {
              const ref = String(p.record);
              const r = typeOf(ref).r;
              const wanted = String(p.field).trim().toLowerCase();
              const field = fieldsOf(orgOf(call), r.type).find((f) => f.key === wanted || f.label.toLowerCase() === wanted);
              if (!field) throw new OperationError(400, `no field "${String(p.field)}" on ${r.type} records`);
              const text = String(p.value);
              const value =
                field.kind === "yesNo" ? /^(yes|ano|true|1)$/i.test(text) : field.kind === "multiChoice" ? text.split(",").map((v) => v.trim()) : text;
              await self().commands.setValues(call, { ref, values: { [field.key]: value } });
            },
          },
        },
      });

      ctx.privacy.handle(clientTarget, {
        export: (_call, id) => {
          const rows = db
            .select()
            .from(fieldsValue)
            .where(eq(fieldsValue.ref, `${clientTarget}:${id}`))
            .all();
          return rows.length ? { customFields: rows.map((r) => ({ values: json(r.values, {}), updatedAt: iso(r.updatedAt) })) } : undefined;
        },
        erase: (_call, id) => ({
          removed: db
            .delete(fieldsValue)
            .where(eq(fieldsValue.ref, `${clientTarget}:${id}`))
            .run().changes,
        }),
      });
      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select().from(fieldsValue).where(eq(fieldsValue.updatedBy, userId)).all().length;
          return n ? { customFieldsLastChanged: n } : undefined;
        },
        erase: (_call, userId) => ({ anonymized: db.update(fieldsValue).set({ updatedBy: null }).where(eq(fieldsValue.updatedBy, userId)).run().changes }),
      });

      return {
        queries: {
          definitions: (call, { type, language = "en" }) => {
            if (type && !options.types[type]) throw new OperationError(400, `no custom fields on "${type}" records`);
            return (type ? [type] : Object.keys(options.types)).map((t) => definition(orgOf(call), t, language));
          },
          values: async (call, { ref }) => {
            await requireAccess(call, ref, "read");
            return valuesOf(orgOf(call), ref);
          },
          find: async (call, { type, key, value }) => {
            if (!options.types[type]) throw new OperationError(400, `no custom fields on "${type}" records`);
            const rows = db
              .select()
              .from(fieldsValue)
              .where(and(eq(fieldsValue.orgId, orgOf(call)), like(fieldsValue.ref, `${type}:%`)))
              .all();
            const out: string[] = [];
            for (const row of rows) {
              const v = json<Answers>(row.values, {})[key];
              const hit = Array.isArray(v) ? v.includes(String(value)) : v === value || (typeof value === "string" && String(v) === value);
              if (hit && (await options.types[type]!.access(call, parseRef(row.ref)!, "read"))) out.push(row.ref);
              if (out.length >= 500) break;
            }
            return out;
          },
          context: async (call, { refs = [], language }) => {
            const items: ContextItem[] = [];
            const yesNo = language === "cs" ? { yes: "ano", no: "ne" } : { yes: "yes", no: "no" };
            for (const ref of new Set(refs)) {
              const r = parseRef(ref);
              const type = r && options.types[r.type];
              if (!r || !type || !(await type.access(call, r, "read"))) continue;
              const v = valuesOf(orgOf(call), ref);
              const shown = v.fields.filter((f) => v.values[f.key] !== undefined);
              if (!shown.length) continue;
              items.push({
                ref,
                title: language === "cs" ? "Další údaje" : "More details",
                facts: Object.fromEntries(shown.map((f) => [f.label, answerText(f, v.values[f.key], yesNo)])),
                text: "",
                link: null,
              });
            }
            return items;
          },
          automation: automation.catalog,
        },
        commands: {
          saveDefinitions: async (call, { type, fields }) => {
            if (!(await ctx.can(call, "fields:manage"))) throw new OperationError(403, "defining fields needs fields:manage");
            if (!options.types[type]) throw new OperationError(400, `no custom fields on "${type}" records`);
            const values = { fields: JSON.stringify(fields), updatedAt: now() };
            db.insert(fieldsDefinition)
              .values({ orgId: orgOf(call), type, ...values })
              .onConflictDoUpdate({ target: [fieldsDefinition.orgId, fieldsDefinition.type], set: values })
              .run();
            await ctx.emit(call, "changed", { ref: `${type}:*` });
            return definition(orgOf(call), type, "en");
          },
          setValues: async (call, { ref, values }) => {
            const r = await requireAccess(call, ref, "write");
            const orgId = orgOf(call);
            const fields = fieldsOf(orgId, r.type);
            const unknown = Object.keys(values).filter((k) => !fields.some((f) => f.key === k));
            if (unknown.length) throw new OperationError(400, `no such fields: ${unknown.join(", ")}`);
            const before = json<Answers>(stored(orgId, ref)?.values, {});
            const merged: Record<string, unknown> = { ...before };
            for (const [k, v] of Object.entries(values)) {
              if (v === null) delete merged[k];
              else merged[k] = v;
            }
            // Check the fields being set; required ones only once something is set at all.
            const touched = fields.filter((f) => f.key in values);
            const { answers: checked, problems } = checkAnswers(
              touched.map((f) => ({ ...f, required: false })),
              merged,
            );
            if (problems.length) throw new OperationError(400, `values don't fit: ${problems.map((p) => p.key).join(", ")}`);
            const next: Answers = Object.fromEntries(Object.entries(merged).filter(([k]) => !(k in values))) as Answers;
            Object.assign(next, checked);
            const row = { values: JSON.stringify(next), updatedAt: now(), updatedBy: call.userId };
            db.insert(fieldsValue)
              .values({ orgId, ref, ...row })
              .onConflictDoUpdate({ target: [fieldsValue.orgId, fieldsValue.ref], set: row })
              .run();
            const changed = Object.keys(values).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(next[k]));
            if (changed.length) await ctx.emit(call, "updated", { orgId, ref, type: r.type, changed, values: next, by: call.userId, at: row.updatedAt });
            await ctx.emit(call, "changed", { ref });
            return valuesOf(orgId, ref);
          },
          automate: automation.automate,
        },
      };
    },
  });
}
