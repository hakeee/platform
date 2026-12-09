import { OperationError, type Client } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, json, parseRef, resolveOptions, type ModuleOptions, type RefAccess } from "@hakeee/module-kit";
import { defineAutomation, type Label } from "@hakeee/module-kit/automation";
import { answerText, checkAnswers, type Answers, type FormField } from "@hakeee/module-kit/forms";
import type { ContextItem } from "@hakeee/module-kit/knowledge";
import { defineMetrics } from "@hakeee/module-kit/metrics";
import { defineRecords, matchesQuery } from "@hakeee/module-kit/records";
import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { formsContract, type Form, type FormRequest, type Submission } from "./contract.js";
import * as schema from "./schema.js";

const { formsForm, formsSubmission, formsRequest } = schema;
type FormRow = typeof formsForm.$inferSelect;
type SubmissionRow = typeof formsSubmission.$inferSelect;
type RequestRow = typeof formsRequest.$inferSelect;
const L = (en: string, cs: string): Label => ({ en, cs });

export interface FormsOptions extends ModuleOptions {
  /**
   * Who may fill in forms about a record and read what was filled in: usually "may this caller see that
   * record", asked of the owning module. Records of a type with no rule are refused.
   */
  access?: Readonly<Record<string, RefAccess>>;
  /** Privacy: which `about` type is the client subject. Default `client`. */
  clientTarget?: string;
}

/** The submission's fingerprint: everything that makes it what it is, in a fixed order. */
export function submissionHash(s: {
  formId: number;
  formVersion: number;
  fields: readonly FormField[];
  about: string | null;
  answers: Answers;
  via: string;
  submittedBy: number | null;
  createdAt: number;
}): string {
  const canonical = JSON.stringify([
    s.formId,
    s.formVersion,
    s.fields,
    s.about,
    Object.keys(s.answers)
      .sort()
      .map((k) => [k, s.answers[k]]),
    s.via,
    s.submittedBy,
    s.createdAt,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

/** The answers' problems as the 400 a form shows next to its fields. */
class AnswersError extends OperationError {
  constructor(readonly problems: { key: string; problem: string }[]) {
    super(400, `answers don't pass: ${problems.map((p) => `${p.key} ${p.problem}`).join(", ")}`);
  }
}

export function createFormsServer(options: FormsOptions = {}) {
  const { orgOf, now } = resolveOptions(options);
  const clientTarget = options.clientTarget ?? "client";
  return defineServerModule({
    contract: formsContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const self = () => (ctx.use as unknown as (c: typeof formsContract) => Client<typeof formsContract>)(formsContract);

      const allowed = async (call: Caller, about: string, mode: "read" | "write") => {
        const r = parseRef(about);
        const rule = r && options.access?.[r.type];
        return !!rule && !!r && (await rule(call, r, mode));
      };
      const fieldsOf = (text: string) => json<FormField[]>(text, []);
      const formDto = (f: FormRow): Form => ({
        id: f.id,
        name: f.name,
        description: f.description,
        fields: fieldsOf(f.fields),
        version: f.version,
        portal: f.portal,
        archived: f.archived,
        submissions: db.select({ n: count() }).from(formsSubmission).where(eq(formsSubmission.formId, f.id)).get()!.n,
        updatedAt: iso(f.updatedAt),
      });
      const submissionDto = (s: SubmissionRow): Submission => ({
        id: s.id,
        formId: s.formId,
        formName: s.formName,
        formVersion: s.formVersion,
        fields: fieldsOf(s.fields),
        about: s.about,
        answers: json(s.answers, {}),
        via: s.via,
        submittedBy: s.submittedBy,
        signedBy: s.signedBy,
        hash: s.hash,
        createdAt: iso(s.createdAt),
      });
      const requestDto = (r: RequestRow, formName: string): FormRequest => ({
        id: r.id,
        formId: r.formId,
        formName,
        about: r.about,
        due: r.due,
        status: r.status,
        requestedBy: r.requestedBy,
        submissionId: r.submissionId,
        createdAt: iso(r.createdAt),
      });
      const formFor = (call: Caller, id: number) => {
        const f = db
          .select()
          .from(formsForm)
          .where(and(eq(formsForm.id, id), eq(formsForm.orgId, orgOf(call))))
          .get();
        if (!f) throw new OperationError(404, "no such form");
        return f;
      };
      const formNames = (call: Caller) =>
        new Map(
          db
            .select()
            .from(formsForm)
            .where(eq(formsForm.orgId, orgOf(call)))
            .all()
            .map((f) => [f.id, f.name]),
        );
      /** Submissions the caller may read: about records they may see, or about none. */
      const readable = async (call: Caller, rows: readonly SubmissionRow[]) => {
        const seen = new Map<string, boolean>();
        const out: SubmissionRow[] = [];
        for (const s of rows) {
          if (s.about) {
            if (!seen.has(s.about)) seen.set(s.about, await allowed(call, s.about, "read"));
            if (!seen.get(s.about)) continue;
          }
          out.push(s);
        }
        return out;
      };
      const summary = (s: SubmissionRow, language = "en") => {
        const answers = json<Answers>(s.answers, {});
        const yesNo = language === "cs" ? { yes: "ano", no: "ne" } : { yes: "yes", no: "no" };
        return fieldsOf(s.fields)
          .filter((f) => f.kind !== "info" && answers[f.key] !== undefined)
          .map((f) => `${f.label}: ${answerText(f, answers[f.key], yesNo)}`)
          .join("\n");
      };
      const facts = (s: SubmissionRow) => ({
        orgId: s.orgId,
        submissionId: s.id,
        ref: `submission:${s.id}`,
        formId: s.formId,
        form: s.formName,
        about: s.about,
        via: s.via,
        submittedBy: s.submittedBy,
        signedBy: s.signedBy,
        summary: summary(s),
        at: s.createdAt,
      });
      const changed = (call: Caller) => ctx.emit(call, "changed", {});

      /** Stores a submission: checks the answers against the form as it is now, signs and fingerprints it. */
      const store = async (call: Caller, f: FormRow, about: string | null, given: Record<string, unknown>, via: "staff" | "portal") => {
        const fields = fieldsOf(f.fields);
        const { answers, problems } = checkAnswers(fields, given);
        if (problems.length) throw new AnswersError(problems);
        const signature = fields.find((x) => x.kind === "signature" && typeof answers[x.key] === "string");
        const base = {
          formId: f.id,
          formVersion: f.version,
          fields,
          about,
          answers,
          via,
          submittedBy: via === "staff" ? call.userId : null,
          createdAt: now(),
        };
        const row = db
          .insert(formsSubmission)
          .values({
            ...base,
            orgId: f.orgId,
            formName: f.name,
            fields: JSON.stringify(fields),
            answers: JSON.stringify(answers),
            signedBy: signature ? String(answers[signature.key]) : null,
            hash: submissionHash(base),
          })
          .returning()
          .get();
        await ctx.emit(call, "submitted", facts(row));
        await changed(call);
        return row;
      };

      const automation = defineAutomation<Caller>({
        contract: formsContract,
        triggers: {
          submitted: {
            label: L("A form is filled in", "Formulář je vyplněn"),
            fields: [
              { path: "ref", label: L("The submission", "Vyplněný formulář"), kind: "ref", ref: "submission" },
              {
                path: "formId",
                label: L("Form", "Formulář"),
                kind: "number",
                ref: "form",
                choices: (call) => [...formNames(call)].map(([value, label]) => ({ value: String(value), label })),
              },
              { path: "form", label: L("Form name", "Název formuláře") },
              { path: "about", label: L("About (record)", "O záznamu"), kind: "ref" },
              {
                path: "via",
                label: L("Filled in by", "Vyplnil(a)"),
                choices: [
                  { value: "staff", label: L("Staff", "Tým") },
                  { value: "portal", label: L("The client (portal)", "Klient (portál)") },
                ],
              },
              { path: "submittedBy", label: L("Staff member", "Člen týmu"), kind: "person" },
              { path: "signedBy", label: L("Signed by", "Podepsal(a)") },
              { path: "summary", label: L("Answers", "Odpovědi") },
            ],
            idFrom: ["submissionId"],
          },
          requested: {
            label: L("A client is asked to fill in a form", "Klient je požádán o vyplnění formuláře"),
            fields: [
              { path: "formId", label: L("Form", "Formulář"), kind: "number", ref: "form" },
              { path: "form", label: L("Form name", "Název formuláře") },
              { path: "about", label: L("The client", "Klient"), kind: "ref" },
              { path: "by", label: L("Asked by", "Požádal(a)"), kind: "person" },
            ],
            idFrom: ["requestId"],
          },
        },
        actions: {
          request: {
            label: L("Ask a client to fill in a form (portal)", "Požádat klienta o vyplnění formuláře (portál)"),
            params: [
              {
                key: "form",
                label: L("Form", "Formulář"),
                kind: "choice",
                required: true,
                choices: (call) =>
                  db
                    .select()
                    .from(formsForm)
                    .where(and(eq(formsForm.orgId, orgOf(call)), eq(formsForm.portal, true), eq(formsForm.archived, false)))
                    .all()
                    .map((f) => ({ value: String(f.id), label: f.name })),
              },
              { key: "about", label: L("The client", "Klient"), kind: "ref", required: true, help: L("E.g. {about} or {ref}.", "Např. {about} nebo {ref}.") },
              { key: "dueInDays", label: L("Due in days", "Termín za dní"), kind: "number" },
            ],
            returns: [{ path: "requestId", label: L("The request", "Žádost"), kind: "number" }],
            run: async (call, p) => {
              const due = p.dueInDays === undefined ? undefined : new Date(now() + Math.round(Number(p.dueInDays)) * 86_400_000).toISOString().slice(0, 10);
              const r = await self().commands.request(call, { formId: Number(p.form), about: String(p.about), ...(due ? { due } : {}) });
              return { requestId: r.id };
            },
          },
        },
      });

      const records = defineRecords<Caller>({
        form: {
          label: L("Form", "Formulář"),
          search: (call, query, limit) =>
            db
              .select()
              .from(formsForm)
              .where(eq(formsForm.orgId, orgOf(call)))
              .all()
              .filter((f) => matchesQuery(f.name, query))
              .sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name))
              .slice(0, limit)
              .map((f) => ({ id: f.id, label: f.name })),
          get: (call, ids) =>
            db
              .select()
              .from(formsForm)
              .where(and(eq(formsForm.orgId, orgOf(call)), inArray(formsForm.id, ids.map(Number).filter(Number.isInteger))))
              .all()
              .map((f) => ({ id: f.id, label: f.name })),
        },
        submission: {
          label: L("Filled-in form", "Vyplněný formulář"),
          search: async (call, query, limit) =>
            (
              await readable(
                call,
                db
                  .select()
                  .from(formsSubmission)
                  .where(eq(formsSubmission.orgId, orgOf(call)))
                  .orderBy(desc(formsSubmission.id))
                  .limit(300)
                  .all(),
              )
            )
              .filter((s) => matchesQuery(`${s.formName} ${s.signedBy ?? ""}`, query))
              .slice(0, limit)
              .map((s) => ({ id: s.id, label: s.formName, hint: `${iso(s.createdAt).slice(0, 10)}${s.signedBy ? ` · ${s.signedBy}` : ""}` })),
          get: async (call, ids) => {
            const wanted = ids.map(Number).filter(Number.isInteger);
            if (!wanted.length) return [];
            const rows = db
              .select()
              .from(formsSubmission)
              .where(and(eq(formsSubmission.orgId, orgOf(call)), inArray(formsSubmission.id, wanted)))
              .all();
            return (await readable(call, rows)).map((s) => ({ id: s.id, label: s.formName, hint: iso(s.createdAt).slice(0, 10) }));
          },
        },
      });

      const readableAbout = async (call: Caller, about: string | null, seen: Map<string, boolean>) => {
        if (!about) return true;
        if (!seen.has(about)) seen.set(about, await allowed(call, about, "read"));
        return seen.get(about)!;
      };
      const metrics = defineMetrics<Caller>(
        {
          submissions: {
            label: L("Forms filled in", "Vyplněné formuláře"),
            unit: "count",
            points: async (call, from, to) => {
              const rows = db
                .select({ about: formsSubmission.about, createdAt: formsSubmission.createdAt })
                .from(formsSubmission)
                .where(eq(formsSubmission.orgId, orgOf(call)))
                .all();
              const seen = new Map<string, boolean>();
              const out = [];
              for (const r of rows) {
                const date = new Date(r.createdAt).toISOString().slice(0, 10);
                if (date >= from && date <= to && (await readableAbout(call, r.about, seen))) out.push({ date, value: 1 });
              }
              return out;
            },
          },
          open: {
            label: L("Forms asked for, not yet filled in", "Vyžádané, dosud nevyplněné formuláře"),
            unit: "count",
            current: async (call) => {
              const rows = db
                .select({ about: formsRequest.about })
                .from(formsRequest)
                .where(and(eq(formsRequest.orgId, orgOf(call)), eq(formsRequest.status, "open")))
                .all();
              const seen = new Map<string, boolean>();
              let n = 0;
              for (const r of rows) if (await readableAbout(call, r.about, seen)) n++;
              return n;
            },
          },
        },
        { error: (m) => new OperationError(400, m) },
      );

      ctx.privacy.handle("client", {
        export: (_call, clientId) => {
          const about = `${clientTarget}:${clientId}`;
          const rows = db.select().from(formsSubmission).where(eq(formsSubmission.about, about)).all();
          const requests = db.select().from(formsRequest).where(eq(formsRequest.about, about)).all();
          return rows.length || requests.length
            ? {
                forms: rows.map((s) => ({ form: s.formName, filledIn: iso(s.createdAt), via: s.via, signedBy: s.signedBy, answers: json(s.answers, {}) })),
                requests: requests.map((r) => ({ formId: r.formId, status: r.status, createdAt: iso(r.createdAt) })),
              }
            : undefined;
        },
        erase: (_call, clientId) => {
          const about = `${clientTarget}:${clientId}`;
          const removed = db.delete(formsSubmission).where(eq(formsSubmission.about, about)).run().changes;
          return { removed: removed + db.delete(formsRequest).where(eq(formsRequest.about, about)).run().changes };
        },
      });
      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select({ n: count() }).from(formsSubmission).where(eq(formsSubmission.submittedBy, userId)).get()!.n;
          return n ? { formsFilledIn: n } : undefined;
        },
        // What they filled in stays with the record; who did doesn't. (The hash still proves what was filled in when.)
        erase: (_call, userId) => ({
          anonymized:
            db.update(formsSubmission).set({ submittedBy: null }).where(eq(formsSubmission.submittedBy, userId)).run().changes +
            db.update(formsRequest).set({ requestedBy: null }).where(eq(formsRequest.requestedBy, userId)).run().changes,
        }),
      });

      const context = async (call: Caller, refs: readonly string[], language: string): Promise<ContextItem[]> => {
        const cs = language === "cs";
        const items: ContextItem[] = [];
        for (const target of new Set(refs)) {
          const r = parseRef(target);
          if (!r) continue;
          if (r.type === "submission") {
            const row = db
              .select()
              .from(formsSubmission)
              .where(and(eq(formsSubmission.orgId, orgOf(call)), eq(formsSubmission.id, Number(r.id))))
              .get();
            const [s] = row ? await readable(call, [row]) : [];
            if (s)
              items.push({
                ref: target,
                title: s.formName,
                facts: { filledIn: iso(s.createdAt).slice(0, 10), signedBy: s.signedBy },
                text: summary(s, language),
                link: null,
              });
          } else if (r.type !== "form" && (await allowed(call, target, "read"))) {
            const rows = db
              .select()
              .from(formsSubmission)
              .where(and(eq(formsSubmission.orgId, orgOf(call)), eq(formsSubmission.about, target)))
              .orderBy(desc(formsSubmission.id))
              .limit(5)
              .all();
            if (rows.length)
              items.push({
                ref: target,
                title: cs ? "Vyplněné formuláře" : "Forms filled in",
                facts: {},
                text: rows.map((s) => `## ${s.formName} (${iso(s.createdAt).slice(0, 10)})\n${summary(s, language).slice(0, 1500)}`).join("\n\n"),
                link: null,
              });
          }
        }
        return items;
      };

      return {
        queries: {
          forms: (call, { includeArchived }) =>
            db
              .select()
              .from(formsForm)
              .where(and(eq(formsForm.orgId, orgOf(call)), ...(includeArchived ? [] : [eq(formsForm.archived, false)])))
              .all()
              .sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name))
              .map(formDto),
          form: (call, { id }) => formDto(formFor(call, id)),
          submissions: async (call, { formId, about, limit }) => {
            if (about && !(await allowed(call, about, "read"))) throw new OperationError(404, "no such record");
            if (formId !== undefined) formFor(call, formId);
            const rows = db
              .select()
              .from(formsSubmission)
              .where(
                and(
                  eq(formsSubmission.orgId, orgOf(call)),
                  ...(formId === undefined ? [] : [eq(formsSubmission.formId, formId)]),
                  ...(about ? [eq(formsSubmission.about, about)] : []),
                ),
              )
              .orderBy(desc(formsSubmission.id))
              .limit(limit ?? 100)
              .all();
            return (await readable(call, rows)).map(submissionDto);
          },
          verify: async (call, { id }) => {
            const row = db
              .select()
              .from(formsSubmission)
              .where(and(eq(formsSubmission.id, id), eq(formsSubmission.orgId, orgOf(call))))
              .get();
            const [s] = row ? await readable(call, [row]) : [];
            if (!s) throw new OperationError(404, "no such submission");
            const expected = submissionHash({
              formId: s.formId,
              formVersion: s.formVersion,
              fields: fieldsOf(s.fields),
              about: s.about,
              answers: json(s.answers, {}),
              via: s.via,
              submittedBy: s.submittedBy,
              createdAt: s.createdAt,
            });
            return { valid: expected === s.hash };
          },
          requests: async (call, { about }) => {
            if (!(await allowed(call, about, "read"))) throw new OperationError(404, "no such record");
            const names = formNames(call);
            return db
              .select()
              .from(formsRequest)
              .where(and(eq(formsRequest.orgId, orgOf(call)), eq(formsRequest.about, about)))
              .orderBy(desc(formsRequest.id))
              .all()
              .map((r) => requestDto(r, names.get(r.formId) ?? ""));
          },
          lookup: records.lookup,
          context: (call, { refs = [], language }) => context(call, refs, language),
          portal: (call, { subject, language }) =>
            db
              .select()
              .from(formsSubmission)
              .where(and(eq(formsSubmission.orgId, orgOf(call)), eq(formsSubmission.about, subject), eq(formsSubmission.via, "portal")))
              .orderBy(desc(formsSubmission.id))
              .limit(50)
              .all()
              .map((s) => ({
                id: String(s.id),
                section: "forms",
                sectionLabel: language === "cs" ? "Vyplněné formuláře" : "Forms you filled in",
                title: s.signedBy ? `${s.formName} (${language === "cs" ? "podepsáno" : "signed"}: ${s.signedBy})` : s.formName,
                body: summary(s, language),
                date: iso(s.createdAt),
              })),
          portalForms: (call, { subject }) => {
            const open = db
              .select()
              .from(formsRequest)
              .where(and(eq(formsRequest.orgId, orgOf(call)), eq(formsRequest.about, subject), eq(formsRequest.status, "open")))
              .orderBy(asc(formsRequest.id))
              .all();
            const out = [];
            for (const r of open) {
              const f = db.select().from(formsForm).where(eq(formsForm.id, r.formId)).get();
              if (!f || f.archived) continue;
              out.push({
                id: String(r.id),
                title: f.name,
                ...(f.description ? { description: f.description } : {}),
                fields: fieldsOf(f.fields),
                ...(r.due ? { due: r.due } : {}),
              });
            }
            return out;
          },
          metrics: metrics.catalog,
          measure: metrics.measure,
          automation: automation.catalog,
        },
        commands: {
          saveForm: async (call, input) => {
            if (!(await ctx.can(call, "forms:manage"))) throw new OperationError(403, "building forms needs forms:manage");
            const t = now();
            if (input.id === undefined) {
              const row = db
                .insert(formsForm)
                .values({
                  orgId: orgOf(call),
                  name: input.name,
                  description: input.description ?? "",
                  fields: JSON.stringify(input.fields ?? []),
                  portal: input.portal ?? false,
                  archived: input.archived ?? false,
                  createdAt: t,
                  updatedAt: t,
                })
                .returning()
                .get();
              await changed(call);
              return formDto(row);
            }
            const f = formFor(call, input.id);
            const fieldsChanged = input.fields !== undefined && JSON.stringify(input.fields) !== f.fields;
            const row = db
              .update(formsForm)
              .set({
                name: input.name,
                ...(input.description === undefined ? {} : { description: input.description }),
                ...(fieldsChanged ? { fields: JSON.stringify(input.fields), version: f.version + 1 } : {}),
                ...(input.portal === undefined ? {} : { portal: input.portal }),
                ...(input.archived === undefined ? {} : { archived: input.archived }),
                updatedAt: t,
              })
              .where(eq(formsForm.id, f.id))
              .returning()
              .get();
            await changed(call);
            return formDto(row);
          },
          submit: async (call, { formId, about, answers }) => {
            const f = formFor(call, formId);
            if (f.archived) throw new OperationError(409, "this form is archived");
            if (about && !(await allowed(call, about, "write"))) throw new OperationError(404, "no such record");
            return submissionDto(await store(call, f, about ?? null, answers, "staff"));
          },
          request: async (call, { formId, about, due }) => {
            const f = formFor(call, formId);
            if (!f.portal || f.archived) throw new OperationError(409, "this form can't be sent to clients");
            if (!(await allowed(call, about, "write"))) throw new OperationError(404, "no such record");
            const existing = db
              .select()
              .from(formsRequest)
              .where(and(eq(formsRequest.orgId, orgOf(call)), eq(formsRequest.formId, f.id), eq(formsRequest.about, about), eq(formsRequest.status, "open")))
              .get();
            // Asking again for the same form changes the due date, not the number of requests.
            const row = existing
              ? db
                  .update(formsRequest)
                  .set({ due: due ?? existing.due })
                  .where(eq(formsRequest.id, existing.id))
                  .returning()
                  .get()
              : db
                  .insert(formsRequest)
                  .values({ orgId: orgOf(call), formId: f.id, about, due: due ?? null, status: "open", requestedBy: call.userId, createdAt: now() })
                  .returning()
                  .get();
            if (!existing)
              await ctx.emit(call, "requested", { orgId: row.orgId, requestId: row.id, formId: f.id, form: f.name, about, by: call.userId, at: row.createdAt });
            await changed(call);
            return requestDto(row, f.name);
          },
          cancelRequest: async (call, { id }) => {
            const r = db
              .select()
              .from(formsRequest)
              .where(and(eq(formsRequest.id, id), eq(formsRequest.orgId, orgOf(call))))
              .get();
            if (!r || !(await allowed(call, r.about, "write"))) throw new OperationError(404, "no such request");
            if (r.status !== "open") throw new OperationError(409, "this request isn't open");
            const row = db.update(formsRequest).set({ status: "cancelled" }).where(eq(formsRequest.id, id)).returning().get();
            await changed(call);
            return requestDto(row, formFor(call, r.formId).name);
          },
          removeSubmission: async (call, { id }) => {
            if (!(await ctx.can(call, "forms:manageAll"))) throw new OperationError(403, "removing what was filled in needs forms:manageAll");
            const removed = db
              .delete(formsSubmission)
              .where(and(eq(formsSubmission.id, id), eq(formsSubmission.orgId, orgOf(call))))
              .run().changes;
            if (removed) await changed(call);
            return { removed: removed > 0 };
          },
          portalSubmit: async (call, { subject, id, answers }) => {
            const r = db
              .select()
              .from(formsRequest)
              .where(
                and(eq(formsRequest.id, Number(id)), eq(formsRequest.orgId, orgOf(call)), eq(formsRequest.about, subject), eq(formsRequest.status, "open")),
              )
              .get();
            if (!r) throw new OperationError(404, "no such form, or it's done");
            const f = formFor(call, r.formId);
            const row = await store(call, f, subject, answers, "portal");
            db.update(formsRequest).set({ status: "done", submissionId: row.id }).where(eq(formsRequest.id, r.id)).run();
            return { ok: true as const };
          },
          automate: automation.automate,
        },
      };
    },
  });
}
