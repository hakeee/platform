import { fileURLToPath } from "node:url";
import { OperationError } from "../contract.js";
import { defineServerModule, type OperationEvent } from "../server/index.js";
import { auditContract, type AuditEvent, type AuditOutcome } from "./contract.js";
import { DEFAULT_NAMED_FIELDS, describeInput } from "./describe.js";
import { auditEvent } from "./schema.js";

export { describeInput, DEFAULT_NAMED_FIELDS } from "./describe.js";

/** One line for the trail. Ids and short named values only, never contents. */
export interface AuditRecord {
  action: string;
  outcome: AuditOutcome;
  actorId?: number | null;
  targetUserId?: number | null;
  orgId?: number | null;
  email?: string | null;
  ip?: string | null;
  detail?: string | null;
}

/** What vault-service's `onAudit` reports (its `AuthAuditEvent`), structurally. */
export interface AuthAuditLike {
  action: string;
  outcome: "ok" | "failed" | "blocked" | "refused";
  userId?: number;
  email?: string;
  ip: string;
  detail?: string;
}

export interface AuditOptions {
  /** How long events are kept (default 90 days); older ones are pruned hourly and at boot. */
  retentionDays?: number;
  /** Reads worth a line even when they work (whole-business exports, data requests), as `module:operation`. */
  sensitiveQueries?: readonly string[];
  /** Fields kept besides ids, by action prefix (`"messaging:saveTemplate": ["key", "language"]`); added to the defaults. */
  namedFields?: Readonly<Record<string, readonly string[]>>;
  logError?: (error: unknown, message: string) => void;
  /** The clock, for tests. */
  now?: () => number;
}

interface Raw {
  prepare(sql: string): { run(...params: unknown[]): { changes: number }; all(...params: unknown[]): unknown[] };
}

interface Row {
  id: number;
  at: number;
  org_id: number | null;
  actor_id: number | null;
  action: string;
  outcome: string;
  target_user_id: number | null;
  email: string | null;
  ip: string | null;
  detail: string | null;
}

const toDto = (r: Row): AuditEvent => ({
  id: r.id,
  at: new Date(r.at).toISOString(),
  orgId: r.org_id,
  actorId: r.actor_id,
  action: r.action,
  outcome: r.outcome as AuditOutcome,
  targetUserId: r.target_user_id,
  email: r.email,
  ip: r.ip,
  detail: r.detail,
});

const targetOf = (input: unknown): number | undefined => {
  const userId = input && typeof input === "object" ? (input as { userId?: unknown }).userId : undefined;
  return typeof userId === "number" ? userId : undefined;
};

/**
 * The built-in audit trail. Install `module` in the host, pass `onOperation`
 * as the host's `onOperation` and `onAuth` as vault-service's `onAudit`; call
 * `record` for anything else (server commands as `cli:...`). Writing isn't an
 * operation: nobody can call it, so IAM doesn't gate it, and a failed write is
 * logged, never thrown into the request.
 */
export function createAudit(options: AuditOptions = {}) {
  const retentionMs = (options.retentionDays ?? 90) * 86_400_000;
  const sensitive = new Set(options.sensitiveQueries ?? []);
  const namedFields = { ...DEFAULT_NAMED_FIELDS, ...options.namedFields };
  const now = options.now ?? Date.now;
  const logError = options.logError ?? ((error, message) => console.error(message, error));
  let raw: Raw | undefined;

  function record(event: AuditRecord): void {
    try {
      if (!raw) throw new Error("the audit module isn't installed in a server host");
      raw
        .prepare(
          `INSERT INTO audit_event (at, org_id, actor_id, action, outcome, target_user_id, email, ip, detail)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          now(),
          event.orgId ?? null,
          event.actorId ?? null,
          event.action,
          event.outcome,
          event.targetUserId ?? null,
          event.email ?? null,
          event.ip ?? null,
          event.detail ? event.detail.slice(0, 500) : null,
        );
    } catch (error) {
      logError(error, "audit: write failed");
    }
  }

  /** Drops events older than the retention; returns how many. */
  function prune(): number {
    if (!raw) return 0;
    return raw.prepare("DELETE FROM audit_event WHERE at < ?").run(now() - retentionMs).changes;
  }

  const module = defineServerModule({
    contract: auditContract,
    schema: { auditEvent },
    migrationsFolder: fileURLToPath(new URL("../../migrations/audit", import.meta.url)),
    implement: (ctx) => {
      // Raw SQL, like IAM: the app's drizzle copy and ours may differ (linked repos).
      raw = (ctx.db as unknown as { $client: Raw }).$client;
      setTimeout(prune, 5_000).unref();
      setInterval(prune, 60 * 60_000).unref();
      const about = "(actor_id = ? OR target_user_id = ?)";
      // GDPR: the trail is kept for accountability (and only for the retention), but a person can see what it
      // says about them, and erasure drops what identifies them beyond the account id (typed email, address).
      // Rows recorded before an account existed (or by typed email alone) have no
      // actor/target id: the coordinator's terms carry the subject's addresses, so
      // export/erase match those too — otherwise that slice escapes both.
      const aboutTerms = (terms: readonly string[]) => {
        const emails = terms.filter((t) => t.includes("@"));
        return emails.length > 0
          ? { where: `(${about} OR email IN (${emails.map(() => "?").join(",")}))`, params: emails }
          : { where: about, params: [] as string[] };
      };
      ctx.privacy.handle("user", {
        export: (_call, userId, request) => {
          const { where, params } = aboutTerms(request.terms);
          return {
            events: (raw!.prepare(`SELECT * FROM audit_event WHERE ${where} ORDER BY id DESC`).all(userId, userId, ...params) as Row[]).map(toDto),
          };
        },
        erase: (_call, userId, request) => {
          const { where, params } = aboutTerms(request.terms);
          return {
            anonymized: raw!.prepare(`UPDATE audit_event SET email = NULL, ip = NULL WHERE ${where}`).run(userId, userId, ...params).changes,
          };
        },
      });
      return {
        queries: {
          events: async (call, { before, userId, action, problems, allOrgs, limit = 200 }) => {
            const where: string[] = [];
            const params: unknown[] = [];
            if (call.orgId !== undefined && !allOrgs) {
              where.push("org_id = ?");
              params.push(call.orgId);
            } else if (call.orgId !== undefined && !(await ctx.can(call, "audit:allOrgs"))) {
              throw new OperationError(403, "every organization's events need audit:allOrgs");
            }
            if (before !== undefined) (where.push("id < ?"), params.push(before));
            if (userId !== undefined) (where.push(about), params.push(userId, userId));
            if (action) (where.push("substr(action, 1, ?) = ?"), params.push(action.length, action));
            if (problems) where.push("outcome <> 'ok'");
            const sql = `SELECT * FROM audit_event ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`;
            return (raw!.prepare(sql).all(...params, limit) as Row[]).map(toDto);
          },
        },
      };
    },
  });

  return {
    module,
    record,
    prune,
    /**
     * For the host's `onOperation`: every change anyone makes, every refusal
     * and the sensitive reads, with the org the call acted in.
     */
    onOperation(event: OperationEvent): void {
      const worth = event.kind === "command" || sensitive.has(event.action) || !["ok", "not-found"].includes(event.outcome);
      if (!worth) return;
      record({
        actorId: event.caller.userId,
        orgId: event.caller.orgId ?? null,
        action: event.action,
        outcome: event.outcome,
        targetUserId: targetOf(event.input) ?? null,
        ip: event.ip,
        detail: describeInput(event.action, event.input, namedFields),
      });
    },
    /** For vault-service's `onAudit`: logins, second factors, the vault. Install-wide, so no org. */
    onAuth(event: AuthAuditLike): void {
      record({
        actorId: event.userId ?? null,
        action: event.action,
        outcome: event.outcome,
        email: event.email ?? null,
        ip: event.ip,
        detail: event.detail ?? null,
      });
    },
  };
}

export type Audit = ReturnType<typeof createAudit>;
