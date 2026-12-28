/**
 * The durable job queue every module shares: one host-owned table,
 * `__module_jobs`, in the app's database. Rows carry the module, job
 * name, the caller (user + vault session) and the payload, encrypted with
 * the module's own vault scope - so job payloads are as protected at rest
 * as the module's tables, and only that module can read them.
 */

export const JOBS_TABLE = "__module_jobs";

/**
 * How long a job may wait without running (for an unlock, or out of a dependency's outage) before it fails for good and
 * its payload is scrubbed: counted from when it was queued.
 */
export const MAX_JOB_WAIT_MS = 14 * 86_400_000;

/**
 * @deprecated Nothing reads it: a job's waiting is capped by time now, `MAX_JOB_WAIT_MS`. Exported until 0.4.0 so 0.3.x
 * stays compatible.
 */
export const MAX_JOB_DEFERRALS = 100;

export const JOBS_DDL = `
CREATE TABLE IF NOT EXISTS ${JOBS_TABLE} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module TEXT NOT NULL,
  name TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  org_id INTEGER,
  auth_at INTEGER,
  auth_mfa INTEGER,
  email_verified INTEGER,
  payload BLOB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  deferrals INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  run_at INTEGER NOT NULL,
  error TEXT,
  trace_parent TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ${JOBS_TABLE}_due ON ${JOBS_TABLE} (status, run_at);
`;

export interface JobRow {
  id: number;
  module: string;
  name: string;
  user_id: number;
  session_id: string;
  org_id: number | null;
  /** Login facts captured at enqueue, for policy `when` at run time; null on rows made before. */
  auth_at: number | null;
  auth_mfa: number | null;
  email_verified: number | null;
  payload: Buffer;
  status: "queued" | "running" | "done" | "failed";
  attempts: number;
  /** Times deferred without running; null on rows made before the column existed. */
  deferrals: number | null;
  max_attempts: number;
  run_at: number;
  error: string | null;
  /** W3C traceparent of the trace that queued it (OpenTelemetry); null without telemetry or on older rows. */
  trace_parent?: string | null;
}

/** The slice of better-sqlite3 the queue needs (whatever copy the app uses). */
export interface RawSqlite {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
}

export function createJobStore(sqlite: RawSqlite) {
  const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(", ");
  return {
    ensureTable(): void {
      sqlite.exec(JOBS_DDL);
      sqlite.exec(`CREATE INDEX IF NOT EXISTS ${JOBS_TABLE}_terminal_idx ON ${JOBS_TABLE} (status, updated_at)`);
      // Tables made before jobs carried the caller's org (and then its login facts).
      const columns = sqlite.prepare(`PRAGMA table_info(${JOBS_TABLE})`).all() as { name: string }[];
      if (!columns.some((c) => c.name === "org_id")) sqlite.exec(`ALTER TABLE ${JOBS_TABLE} ADD COLUMN org_id INTEGER`);
      for (const column of ["auth_at", "auth_mfa", "email_verified"]) {
        if (!columns.some((c) => c.name === column)) sqlite.exec(`ALTER TABLE ${JOBS_TABLE} ADD COLUMN ${column} INTEGER`);
      }
      if (!columns.some((c) => c.name === "deferrals")) sqlite.exec(`ALTER TABLE ${JOBS_TABLE} ADD COLUMN deferrals INTEGER NOT NULL DEFAULT 0`);
      if (!columns.some((c) => c.name === "trace_parent")) sqlite.exec(`ALTER TABLE ${JOBS_TABLE} ADD COLUMN trace_parent TEXT`);
    },

    insert(row: {
      module: string;
      name: string;
      userId: number;
      sessionId: string;
      orgId: number | null;
      auth?: { authenticatedAt?: number; mfa?: boolean; emailVerified?: boolean };
      payload: Buffer;
      maxAttempts: number;
      runAt: number;
      traceParent?: string | undefined;
      /** The host's clock (tests run on a fake one); default `Date.now()`. */
      now?: number;
    }): number {
      const now = row.now ?? Date.now();
      // Retention: terminal rows older than 30 days are deleted opportunistically
      // (sampled, indexed) — finished jobs keep only their audit shadow briefly.
      if (Math.random() < 1 / 32) sqlite.prepare(`DELETE FROM ${JOBS_TABLE} WHERE status IN ('done', 'failed') AND updated_at < ?`).run(now - 30 * 86_400_000);
      const result = sqlite
        .prepare(
          `INSERT INTO ${JOBS_TABLE} (module, name, user_id, session_id, org_id, auth_at, auth_mfa, email_verified, payload, status, attempts, deferrals, max_attempts, run_at, trace_parent, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, 0, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.module,
          row.name,
          row.userId,
          row.sessionId,
          row.orgId,
          row.auth?.authenticatedAt ?? null,
          row.auth?.mfa === undefined ? null : row.auth.mfa ? 1 : 0,
          row.auth?.emailVerified === undefined ? null : row.auth.emailVerified ? 1 : 0,
          row.payload,
          row.maxAttempts,
          row.runAt,
          row.traceParent ?? null,
          now,
          now,
        );
      return Number(result.lastInsertRowid);
    },

    /** Atomically claims the next due job of one of `modules`, or undefined. */
    claimNext(modules: readonly string[], now: number): JobRow | undefined {
      if (modules.length === 0) return undefined;
      for (;;) {
        const next = sqlite
          .prepare(
            `SELECT * FROM ${JOBS_TABLE} WHERE status = 'queued' AND run_at <= ? AND module IN (${placeholders(modules.length)})
             ORDER BY run_at, id LIMIT 1`,
          )
          .get(now, ...modules) as JobRow | undefined;
        if (!next) return undefined;
        const claimed = sqlite.prepare(`UPDATE ${JOBS_TABLE} SET status = 'running', updated_at = ? WHERE id = ? AND status = 'queued'`).run(now, next.id);
        if (claimed.changes === 1) return { ...next, status: "running" };
        // Someone else claimed it between the two statements - try the next one.
      }
    },

    /**
     * Back to the queue without counting an attempt (the vault was locked, or a dependency is down: nothing ran). Capped by
     * time, not by count: a job may wait out an outage of any length up to `maxWaitMs` after it was queued, but one whose
     * person never unlocks again (or a handler that always defers) must not hold its encrypted payload forever. Past that it
     * fails for good and the payload is scrubbed, like any terminal row.
     */
    defer(id: number, runAt: number, now: number = Date.now(), maxWaitMs: number = MAX_JOB_WAIT_MS): "deferred" | "failed" {
      const row = sqlite.prepare(`SELECT deferrals, created_at FROM ${JOBS_TABLE} WHERE id = ?`).get(id) as
        { deferrals: number | null; created_at: number } | undefined;
      if (!row) return "failed";
      const next = (row.deferrals ?? 0) + 1;
      if (now - row.created_at > maxWaitMs) {
        sqlite
          .prepare(`UPDATE ${JOBS_TABLE} SET status = 'failed', deferrals = ?, error = 'waited-too-long', payload = zeroblob(0), updated_at = ? WHERE id = ?`)
          .run(next, now, id);
        return "failed";
      }
      sqlite.prepare(`UPDATE ${JOBS_TABLE} SET status = 'queued', deferrals = ?, run_at = ?, updated_at = ? WHERE id = ?`).run(next, runAt, now, id);
      return "deferred";
    },

    done(id: number): void {
      // Payload scrubbed on completion: terminal rows keep ids/timestamps for
      // debugging, not the (encrypted) payload they no longer need.
      sqlite.prepare(`UPDATE ${JOBS_TABLE} SET status = 'done', error = NULL, payload = zeroblob(0), updated_at = ? WHERE id = ?`).run(Date.now(), id);
    },

    /** Counts an attempt; requeues at `retryAt`, or fails for good once attempts run out. */
    fail(row: JobRow, errorCode: string, retryAt: number): "retry" | "failed" {
      const attempts = row.attempts + 1;
      const final = attempts >= row.max_attempts;
      sqlite
        .prepare(
          `UPDATE ${JOBS_TABLE} SET status = ?, attempts = ?, error = ?, run_at = ?, payload = CASE WHEN ? THEN zeroblob(0) ELSE payload END, updated_at = ? WHERE id = ?`,
        )
        .run(final ? "failed" : "queued", attempts, errorCode, final ? row.run_at : retryAt, final ? 1 : 0, Date.now(), row.id);
      return final ? "failed" : "retry";
    },

    /** After a crash, `running` rows of these modules never finished - requeue them. */
    recoverRunning(modules: readonly string[]): number {
      if (modules.length === 0) return 0;
      return sqlite
        .prepare(`UPDATE ${JOBS_TABLE} SET status = 'queued', updated_at = ? WHERE status = 'running' AND module IN (${placeholders(modules.length)})`)
        .run(Date.now(), ...modules).changes;
    },

    get(id: number): JobRow | undefined {
      return sqlite.prepare(`SELECT * FROM ${JOBS_TABLE} WHERE id = ?`).get(id) as JobRow | undefined;
    },
  };
}

export type JobStore = ReturnType<typeof createJobStore>;

/** 1s, 2s, 4s... capped at 5 minutes. */
export function retryDelayMs(attempts: number): number {
  return Math.min(1000 * 2 ** attempts, 5 * 60_000);
}
