import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AuthMode } from "./auth/mode.js";
import { user } from "./schema.js";
import { authFactsOf, passwordChangeRequired, sessionStatus, type AuthFacts } from "./accountStatus.js";
import { createSessionStore } from "./sessions.js";
import { ensureSessionId, typedSession } from "./session.js";

/**
 * The logged-in caller for a request, or undefined — the non-replying probe
 * behind `createRequireCaller`, for gates that must decide themselves (e.g.
 * the portal module's password mode, where this instance is the *client*
 * realm and the caller is resolved per subject). A session on an admin-set
 * temporary password that must still be changed does not count as signed in.
 *
 * Stricter than `sessionStatus` on purpose: a live DB session row for this
 * exact session id is required. The stateless fallback there exists for
 * pre-row cookies on a realm's own routes; across a realm seam (staff
 * cookie presented to the client realm) it would accept any fresh cookie
 * naming an existing user id — and both realms count ids from 1. With the
 * row required, cross-realm acceptance needs the other realm's key *and* a
 * login row under the same session id there. No row, no caller — and no
 * session id is minted on unauthenticated probes.
 */
export function callerOfSession(db: BetterSQLite3Database<any>, request: FastifyRequest): { userId: number; sessionId: string } | undefined {
  const session = typedSession(request);
  const authUserId = session.get("authUserId");
  const sessionId = session.get("id");
  if (authUserId === undefined || sessionId === undefined || sessionStatus(db, session) !== "ok" || passwordChangeRequired(session)) return undefined;
  if (!createSessionStore(db).live(sessionId, Number(authUserId))) return undefined;
  return { userId: Number(authUserId), sessionId };
}

export interface LoggedInCaller {
  userId: number;
  /** The session id; the same one the vault unlocks under, once it does. */
  sessionId: string;
  /** Login facts for policy step-up conditions (module-host IAM `when`). */
  auth?: AuthFacts;
}

export interface RequireCallerConfig {
  db: BetterSQLite3Database<any>;
  mode: AuthMode;
  /** `none` mode's implicit user, as passed to createVaultRoutes. */
  noneMode: { placeholderEmail: string };
}

/**
 * Who's calling, for things that only need a login - not an unlocked
 * vault. Replies 401 and returns undefined when there's no login. In
 * `none` mode the implicit user only exists after the first unlock, so
 * until then it replies 423 like a locked vault.
 *
 * Anything served this way is readable by whoever holds the session
 * cookie, vault or not: never return vault-encrypted data from it.
 */
export function createRequireCaller(config: RequireCallerConfig) {
  let noneModeUserId: number | undefined;

  return function requireCaller(request: FastifyRequest, reply: FastifyReply): LoggedInCaller | undefined {
    const session = typedSession(request);

    if (config.mode === "none") {
      if (noneModeUserId === undefined) {
        const row = config.db.select({ id: user.id }).from(user).where(eq(user.email, config.noneMode.placeholderEmail)).get();
        noneModeUserId = row?.id;
      }
      if (noneModeUserId === undefined) {
        reply.code(423).send({ error: "vault locked" });
        return undefined;
      }
      return { userId: noneModeUserId, sessionId: ensureSessionId(session) };
    }

    const authUserId = session.get("authUserId");
    if (authUserId === undefined || sessionStatus(config.db, session) === "ended") {
      reply.code(401).send({ error: "login required" });
      return undefined;
    }
    if (passwordChangeRequired(session)) {
      reply.code(403).send({ error: "password change required", code: "password_change_required" });
      return undefined;
    }
    return { userId: Number(authUserId), sessionId: ensureSessionId(session), auth: authFactsOf(config.db, session) };
  };
}
