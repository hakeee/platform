import type { FastifyReply, FastifyRequest } from "fastify";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { typedSession } from "./session.js";
import type { SessionCache, VaultHandle } from "./sessionCache.js";
import { authFactsOf, type AuthFacts } from "./accountStatus.js";

export interface UnlockedVaultRequest {
  /** The vault session id - e.g. to enqueue background work a worker can later run against this session. */
  sessionId: string;
  userId: number;
  vault: VaultHandle;
  /** Login facts for policy step-up conditions (module-host IAM `when`). */
  auth?: AuthFacts;
}

export interface RequireVaultOptions {
  /** HTTP status for a locked vault. Default 423 (Locked). */
  lockedStatus?: number;
  /**
   * With the db, the returned `auth` also carries the proven-email fact (and the
   * DB login time) — two indexed reads per call. Without it, `auth` comes from
   * the session cookie alone (login time, second-factor marker).
   */
  db?: BetterSQLite3Database<any>;
}

/**
 * The per-request gate for anything that needs the vault: returns the
 * unlocked vault, or replies `lockedStatus` with `{ error: "vault locked" }`
 * and returns undefined - callers return immediately in that case.
 *
 * ```ts
 * const requireVault = createRequireVault(sessionCache);
 * app.get("/notes", async (request, reply) => {
 *   const unlocked = requireVault(request, reply);
 *   if (!unlocked) return;
 *   const notes = unlocked.vault.scope<"note.body">("notes");
 *   ...
 * });
 * ```
 */
export function createRequireVault(sessionCache: SessionCache, options: RequireVaultOptions = {}) {
  const lockedStatus = options.lockedStatus ?? 423;

  return function requireVault(request: FastifyRequest, reply: FastifyReply): UnlockedVaultRequest | undefined {
    const session = typedSession(request);
    const sessionId = session.get("id");
    const vault = sessionId !== undefined ? sessionCache.getVault(sessionId) : undefined;

    if (sessionId === undefined || !vault) {
      reply.code(lockedStatus).send({ error: "vault locked" });
      return undefined;
    }

    const auth = options.db
      ? authFactsOf(options.db, session)
      : { authenticatedAt: Number(session.get("loginAt") ?? 0) || undefined, mfa: session.get("authMfa") === "1" };
    return { sessionId, userId: vault.userId, vault, auth };
  };
}
