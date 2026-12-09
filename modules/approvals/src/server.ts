import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, parseRef, resolveOptions, type ModuleOptions, type RefAccess } from "@hakeee/module-kit";
import { defineAutomation, say, type Label } from "@hakeee/module-kit/automation";
import type { ContextItem } from "@hakeee/module-kit/knowledge";
import { defineMetrics } from "@hakeee/module-kit/metrics";
import { defineRecords, matchesQuery } from "@hakeee/module-kit/records";
import { and, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { approvalsContract, type Request, type Status } from "./contract.js";
import * as schema from "./schema.js";

const { approvalsRequest, approvalsStep } = schema;
type Row = typeof approvalsRequest.$inferSelect;
type StepRow = typeof approvalsStep.$inferSelect;
const L = (en: string, cs: string): Label => ({ en, cs });

export interface ApprovalKind {
  /** Its name ("Leave", "Purchase"). */
  label: Label;
  /** Who's asked when the request names nobody: fixed people, or chosen per request (a project's lead). */
  approvers?: readonly number[] | ((call: Caller, about: string | null) => readonly number[] | Promise<readonly number[]>);
  /** The default mode for this kind. */
  mode?: "any" | "all";
}

/** What happened, for the app to tell people (push's `notify`, an email). */
export interface ApprovalNotice {
  /** `asked`: the approvers, of a new request; `approved` / `rejected`: the requester, once it's settled. */
  what: "asked" | "approved" | "rejected";
  userIds: number[];
  requestId: number;
  title: string;
  about: string | null;
  kind: string | null;
  /** Who asked (`asked`) or who settled it. */
  by: number;
  comment: string;
}

export interface ApprovalsOptions extends ModuleOptions {
  /** Who may see (read) and ask about (write) a record of another module, per type; requests about types with no rule are refused. */
  access?: Readonly<Record<string, RefAccess>>;
  /** The app's kinds of request, with their default approvers. Requests may also have no kind. */
  kinds?: Readonly<Record<string, ApprovalKind>>;
  /** Tells the people asked, and the requester when it's settled. Without it, only the events are raised (for rules). */
  notify?: (call: Caller, notice: ApprovalNotice) => unknown | Promise<unknown>;
  /** Privacy: which `about` type is the client subject. Default `client`. */
  clientTarget?: string;
}

export function createApprovalsServer(options: ApprovalsOptions = {}) {
  const { orgOf, now } = resolveOptions(options);
  const clientTarget = options.clientTarget ?? "client";
  const kinds = options.kinds ?? {};
  return defineServerModule({
    contract: approvalsContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;

      const allowed = async (call: Caller, about: string, mode: "read" | "write") => {
        const ref = parseRef(about);
        const rule = ref && options.access?.[ref.type];
        return !!rule && !!ref && (await rule(call, ref, mode));
      };
      const manager = (call: Caller) => ctx.can(call, "approvals:manage");
      const stepsOf = (ids: readonly number[]) => {
        const map = new Map<number, StepRow[]>();
        if (!ids.length) return map;
        for (const s of db.select().from(approvalsStep).where(inArray(approvalsStep.requestId, ids)).all())
          map.set(s.requestId, [...(map.get(s.requestId) ?? []), s]);
        return map;
      };
      const toDto = (call: Caller, r: Row, steps: readonly StepRow[], language = "en"): Request => ({
        id: r.id,
        kind: r.kind,
        kindLabel: r.kind && kinds[r.kind] ? say(kinds[r.kind]!.label, language) : null,
        about: r.about,
        title: r.title,
        details: r.details,
        requestedBy: r.requestedBy,
        mode: r.mode,
        status: r.status,
        steps: steps.map((s) => ({ userId: s.userId, decision: s.decision, comment: s.comment, decidedAt: isoOrNull(s.decidedAt) })),
        createdAt: iso(r.createdAt),
        decidedAt: isoOrNull(r.decidedAt),
        mine: r.status === "pending" && steps.some((s) => s.userId === call.userId && s.decision === null),
      });
      /** The requester, the people asked, approvals:manage, and whoever may see the record it's about. */
      const visible = async (call: Caller, r: Row, steps: readonly StepRow[], all?: boolean) =>
        r.requestedBy === call.userId ||
        steps.some((s) => s.userId === call.userId) ||
        (all ?? (await manager(call))) ||
        (!!r.about && (await allowed(call, r.about, "read")));
      const dtos = async (call: Caller, rows: readonly Row[], language?: string) => {
        const steps = stepsOf(rows.map((r) => r.id));
        const all = await manager(call);
        const out: Request[] = [];
        for (const r of rows) if (await visible(call, r, steps.get(r.id) ?? [], all)) out.push(toDto(call, r, steps.get(r.id) ?? [], language));
        return out;
      };
      const load = async (call: Caller, id: number, language?: string) => {
        const row = db
          .select()
          .from(approvalsRequest)
          .where(and(eq(approvalsRequest.id, id), eq(approvalsRequest.orgId, orgOf(call))))
          .get();
        const steps = row ? (stepsOf([row.id]).get(row.id) ?? []) : [];
        if (!row || !(await visible(call, row, steps))) throw new OperationError(404, "no such request");
        return { row, steps, dto: toDto(call, row, steps, language) };
      };
      const changed = (call: Caller) => ctx.emit(call, "changed", {});
      const tell = async (call: Caller, notice: ApprovalNotice) => {
        if (options.notify && notice.userIds.length) await options.notify(call, notice);
      };

      const ask = async (
        call: Caller,
        input: { kind?: string; about?: string | null; title: string; details?: string; approvers?: readonly number[]; mode?: "any" | "all" },
      ) => {
        const kind = input.kind ? kinds[input.kind] : undefined;
        if (input.kind && !kind) throw new OperationError(400, `no kind of request "${input.kind}"`);
        if (input.about && !(await allowed(call, input.about, "write"))) throw new OperationError(404, "no such record");
        let approvers = [...new Set(input.approvers ?? [])];
        if (!approvers.length && kind?.approvers)
          approvers = [...new Set(typeof kind.approvers === "function" ? await kind.approvers(call, input.about ?? null) : kind.approvers)];
        approvers = approvers.filter((id) => id !== call.userId);
        if (!approvers.length) throw new OperationError(400, "ask someone other than yourself");
        const orgId = orgOf(call);
        const at = now();
        const row = db
          .insert(approvalsRequest)
          .values({
            orgId,
            kind: input.kind ?? null,
            about: input.about ?? null,
            title: input.title.trim(),
            details: input.details?.trim() ?? "",
            requestedBy: call.userId,
            mode: input.mode ?? kind?.mode ?? "any",
            status: "pending",
            createdAt: at,
          })
          .returning()
          .get();
        db.insert(approvalsStep)
          .values(approvers.map((userId) => ({ orgId, requestId: row.id, userId })))
          .run();
        await ctx.emit(call, "requested", {
          orgId,
          requestId: row.id,
          kind: row.kind,
          about: row.about,
          title: row.title,
          requestedBy: call.userId,
          approvers,
          at,
        });
        await tell(call, {
          what: "asked",
          userIds: approvers,
          requestId: row.id,
          title: row.title,
          about: row.about,
          kind: row.kind,
          by: call.userId,
          comment: "",
        });
        await changed(call);
        return row.id;
      };

      const automation = defineAutomation<Caller>({
        contract: approvalsContract,
        triggers: {
          requested: {
            label: L("Someone asks for an approval", "Někdo žádá o schválení"),
            fields: [
              { path: "title", label: L("What", "Co") },
              { path: "kind", label: L("Kind", "Druh"), choices: Object.entries(kinds).map(([value, k]) => ({ value, label: k.label })) },
              { path: "about", label: L("Record", "Záznam"), kind: "ref" },
              { path: "requestedBy", label: L("Asked by", "Žádá"), kind: "person" },
              { path: "approvers", label: L("People asked", "Dotázaní"), kind: "people" },
            ],
            idFrom: ["requestId"],
          },
          approved: {
            label: L("A request is approved", "Žádost je schválena"),
            fields: [
              { path: "title", label: L("What", "Co") },
              { path: "kind", label: L("Kind", "Druh"), choices: Object.entries(kinds).map(([value, k]) => ({ value, label: k.label })) },
              { path: "about", label: L("Record", "Záznam"), kind: "ref" },
              { path: "requestedBy", label: L("Asked by", "Žádá"), kind: "person" },
            ],
            idFrom: ["requestId"],
          },
          rejected: {
            label: L("A request is rejected", "Žádost je zamítnuta"),
            fields: [
              { path: "title", label: L("What", "Co") },
              { path: "kind", label: L("Kind", "Druh"), choices: Object.entries(kinds).map(([value, k]) => ({ value, label: k.label })) },
              { path: "about", label: L("Record", "Záznam"), kind: "ref" },
              { path: "requestedBy", label: L("Asked by", "Žádá"), kind: "person" },
              { path: "by", label: L("Rejected by", "Zamítl(a)"), kind: "person" },
              { path: "comment", label: L("Why", "Proč") },
            ],
            idFrom: ["requestId"],
          },
        },
        actions: {
          request: {
            label: L("Ask for an approval", "Požádat o schválení"),
            params: [
              { key: "title", label: L("What", "Co"), kind: "text", required: true },
              { key: "approvers", label: L("Ask", "Koho"), kind: "people" },
              { key: "kind", label: L("Kind", "Druh"), kind: "choice", choices: Object.entries(kinds).map(([value, k]) => ({ value, label: k.label })) },
              { key: "about", label: L("Record", "Záznam"), kind: "ref" },
              { key: "details", label: L("Details", "Podrobnosti"), kind: "longText" },
            ],
            run: async (call, p) => ({
              requestId: await ask(call, {
                title: String(p.title),
                ...(Array.isArray(p.approvers) && { approvers: p.approvers.map(Number) }),
                ...(p.kind ? { kind: String(p.kind) } : {}),
                ...(p.about ? { about: String(p.about) } : {}),
                ...(p.details ? { details: String(p.details) } : {}),
              }),
            }),
          },
        },
      });

      const records = defineRecords<Caller>({
        approval: {
          label: L("Approval", "Schválení"),
          search: async (call, query, limit) =>
            (
              await dtos(
                call,
                db
                  .select()
                  .from(approvalsRequest)
                  .where(eq(approvalsRequest.orgId, orgOf(call)))
                  .orderBy(desc(approvalsRequest.id))
                  .limit(500)
                  .all(),
              )
            )
              .filter((r) => matchesQuery(r.title, query))
              .slice(0, limit)
              .map((r) => ({ id: r.id, label: r.title, hint: r.status })),
          get: async (call, ids) => {
            const wanted = ids.map(Number).filter(Number.isInteger);
            if (!wanted.length) return [];
            return (
              await dtos(
                call,
                db
                  .select()
                  .from(approvalsRequest)
                  .where(and(eq(approvalsRequest.orgId, orgOf(call)), inArray(approvalsRequest.id, wanted)))
                  .all(),
              )
            ).map((r) => ({ id: r.id, label: r.title, hint: r.status }));
          },
        },
      });

      /** Requests the caller sees, for counting. */
      const seenRequests = async (call: Caller) =>
        dtos(
          call,
          db
            .select()
            .from(approvalsRequest)
            .where(eq(approvalsRequest.orgId, orgOf(call)))
            .all(),
        );
      const metrics = defineMetrics<Caller>(
        {
          asked: {
            label: L("Approvals asked", "Žádosti o schválení"),
            unit: "count",
            points: async (call) => (await seenRequests(call)).map((r) => ({ date: r.createdAt.slice(0, 10), value: 1 })),
          },
          approved: {
            label: L("Approved", "Schváleno"),
            unit: "count",
            points: async (call) =>
              (await seenRequests(call)).filter((r) => r.status === "approved").map((r) => ({ date: r.decidedAt!.slice(0, 10), value: 1 })),
          },
          pending: {
            label: L("Waiting for a decision", "Čeká na rozhodnutí"),
            unit: "count",
            current: async (call) => (await seenRequests(call)).filter((r) => r.status === "pending").length,
          },
        },
        { error: (m) => new OperationError(400, m) },
      );

      const removeRequests = (ids: number[]) => {
        if (!ids.length) return 0;
        db.delete(approvalsStep).where(inArray(approvalsStep.requestId, ids)).run();
        return db.delete(approvalsRequest).where(inArray(approvalsRequest.id, ids)).run().changes;
      };
      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const own = db.select().from(approvalsRequest).where(eq(approvalsRequest.requestedBy, userId)).all();
          const decisions = db.select().from(approvalsStep).where(eq(approvalsStep.userId, userId)).all();
          return own.length || decisions.length
            ? {
                approvalRequests: own.map((r) => ({ title: r.title, details: r.details, status: r.status, createdAt: iso(r.createdAt) })),
                approvalDecisions: decisions.map((s) => ({
                  requestId: s.requestId,
                  decision: s.decision,
                  comment: s.comment,
                  decidedAt: isoOrNull(s.decidedAt),
                })),
              }
            : undefined;
        },
        // Their requests go; their decisions on others' stay (what was decided), without their comments.
        erase: (_call, userId) => ({
          removed: removeRequests(
            db
              .select({ id: approvalsRequest.id })
              .from(approvalsRequest)
              .where(eq(approvalsRequest.requestedBy, userId))
              .all()
              .map((r) => r.id),
          ),
          anonymized: db.update(approvalsStep).set({ comment: "" }).where(eq(approvalsStep.userId, userId)).run().changes,
        }),
      });
      ctx.privacy.handle(clientTarget, {
        export: (_call, id) => {
          const rows = db
            .select()
            .from(approvalsRequest)
            .where(eq(approvalsRequest.about, `${clientTarget}:${id}`))
            .all();
          return rows.length
            ? { approvals: rows.map((r) => ({ title: r.title, details: r.details, status: r.status, createdAt: iso(r.createdAt) })) }
            : undefined;
        },
        erase: (_call, id) => ({
          removed: removeRequests(
            db
              .select({ id: approvalsRequest.id })
              .from(approvalsRequest)
              .where(eq(approvalsRequest.about, `${clientTarget}:${id}`))
              .all()
              .map((r) => r.id),
          ),
        }),
      });

      return {
        queries: {
          requests: async (call, { view = "toDecide", status, about, language }) => {
            const orgId = orgOf(call);
            const where: SQL[] = [eq(approvalsRequest.orgId, orgId)];
            if (status) where.push(eq(approvalsRequest.status, status));
            if (about) {
              if (!(await allowed(call, about, "read"))) throw new OperationError(404, "no such record");
              where.push(eq(approvalsRequest.about, about));
            } else if (view === "mine") where.push(eq(approvalsRequest.requestedBy, call.userId));
            else if (view === "toDecide" || view === "asked") {
              const asked = db
                .select({ id: approvalsStep.requestId, decision: approvalsStep.decision })
                .from(approvalsStep)
                .where(and(eq(approvalsStep.orgId, orgId), eq(approvalsStep.userId, call.userId)))
                .all()
                .filter((s) => view === "asked" || s.decision === null)
                .map((s) => s.id);
              if (!asked.length) return [];
              where.push(inArray(approvalsRequest.id, asked));
              if (view === "toDecide") where.push(eq(approvalsRequest.status, "pending"));
            } else if (!(await manager(call))) throw new OperationError(403, "seeing every request needs approvals:manage");
            const rows = db
              .select()
              .from(approvalsRequest)
              .where(and(...where))
              .orderBy(desc(approvalsRequest.createdAt), desc(approvalsRequest.id))
              .limit(500)
              .all();
            return dtos(call, rows, language);
          },
          request: async (call, { id, language }) => (await load(call, id, language)).dto,
          waiting: (call) => ({
            count: db
              .select({ id: approvalsStep.requestId })
              .from(approvalsStep)
              .innerJoin(approvalsRequest, eq(approvalsRequest.id, approvalsStep.requestId))
              .where(
                and(
                  eq(approvalsStep.orgId, orgOf(call)),
                  eq(approvalsStep.userId, call.userId),
                  isNull(approvalsStep.decision),
                  eq(approvalsRequest.status, "pending"),
                ),
              )
              .all().length,
          }),
          kinds: (_call, { language = "en" }) => Object.entries(kinds).map(([value, k]) => ({ value, label: say(k.label, language) })),
          lookup: records.lookup,
          context: async (call, { refs = [], language }) => {
            const cs = language === "cs";
            const items: ContextItem[] = [];
            for (const ref of new Set(refs)) {
              if (!(await allowed(call, ref, "read"))) continue;
              const rows = db
                .select()
                .from(approvalsRequest)
                .where(and(eq(approvalsRequest.orgId, orgOf(call)), eq(approvalsRequest.about, ref)))
                .orderBy(desc(approvalsRequest.createdAt))
                .limit(10)
                .all();
              if (!rows.length) continue;
              const status: Record<Status, string> = cs
                ? { pending: "čeká", approved: "schváleno", rejected: "zamítnuto", cancelled: "zrušeno" }
                : { pending: "pending", approved: "approved", rejected: "rejected", cancelled: "cancelled" };
              items.push({
                ref,
                title: cs ? "Schvalování" : "Approvals",
                facts: { [cs ? "čeká na schválení" : "pending"]: rows.filter((r) => r.status === "pending").length },
                text: rows.map((r) => `${iso(r.createdAt).slice(0, 10)} ${r.title}: ${status[r.status]}`).join("\n"),
                link: null,
              });
            }
            return items;
          },
          metrics: metrics.catalog,
          measure: metrics.measure,
          automation: automation.catalog,
        },
        commands: {
          ask: async (call, input) => (await load(call, await ask(call, input))).dto,
          decide: async (call, { id, approve, comment = "" }) => {
            const { row, steps } = await load(call, id);
            const step = steps.find((s) => s.userId === call.userId);
            if (!step) throw new OperationError(403, "you aren't asked on this request");
            if (row.status !== "pending") throw new OperationError(409, `the request is ${row.status} already`);
            if (step.decision) throw new OperationError(409, "you've decided already");
            const at = now();
            const decision = approve ? "approved" : "rejected";
            db.update(approvalsStep)
              .set({ decision, comment: comment.trim(), decidedAt: at })
              .where(and(eq(approvalsStep.requestId, id), eq(approvalsStep.userId, call.userId)))
              .run();
            const base = { orgId: row.orgId, requestId: id, kind: row.kind, about: row.about, title: row.title };
            await ctx.emit(call, "decided", { ...base, by: call.userId, approve, comment: comment.trim(), at });
            const allApproved = steps.every((s) => s.userId === call.userId || s.decision === "approved");
            const settled: Status | null = !approve ? "rejected" : row.mode === "any" || allApproved ? "approved" : null;
            if (settled) {
              db.update(approvalsRequest).set({ status: settled, decidedAt: at }).where(eq(approvalsRequest.id, id)).run();
              if (settled === "approved") await ctx.emit(call, "approved", { ...base, requestedBy: row.requestedBy, at });
              else await ctx.emit(call, "rejected", { ...base, requestedBy: row.requestedBy, by: call.userId, comment: comment.trim(), at });
              await tell(call, { what: settled, userIds: [row.requestedBy], ...base, by: call.userId, comment: comment.trim() });
            }
            await changed(call);
            return (await load(call, id)).dto;
          },
          cancel: async (call, { id }) => {
            const { row } = await load(call, id);
            if (row.requestedBy !== call.userId && !(await manager(call))) throw new OperationError(403, "only the requester can withdraw it");
            if (row.status !== "pending") throw new OperationError(409, `the request is ${row.status} already`);
            db.update(approvalsRequest).set({ status: "cancelled", decidedAt: now() }).where(eq(approvalsRequest.id, id)).run();
            await changed(call);
            return (await load(call, id)).dto;
          },
          automate: automation.automate,
        },
      };
    },
  });
}
