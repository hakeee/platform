import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { eq, lt } from "drizzle-orm";
import { revokedSession, user } from "./schema.js";
import type { TypedSession } from "./session.js";
import { createSessionStore, MAX_SESSION_AGE_MS } from "./sessions.js";

export { MAX_SESSION_AGE_MS };

/**
 * Whether a logged-in session still counts. The DB row is the source of truth
 * when there is one (created at login): revoked or expired rows end the session,
 * and its `auth_at` replaces the cookie's login time. Cookies from before rows
 * existed fall back to the stateless checks — comparing the cookie's login time
 * with `sessions_valid_after` (and `disabled_at`), plus the `revoked_session`
 * list logout writes. A couple of indexed reads per request either way.
 */
/** Whether this session logged in on an admin-set temporary password and must replace it before anything else. */
export const passwordChangeRequired = (session: TypedSession): boolean => session.get("mustChangePassword") === "1";

export function sessionStatus(db: BetterSQLite3Database<any>, session: TypedSession): "ok" | "ended" | "anonymous" {
  const authUserId = session.get("authUserId");
  if (authUserId === undefined) return "anonymous";
  const userRow = db
    .select({ disabledAt: user.disabledAt, validAfter: user.sessionsValidAfter })
    .from(user)
    .where(eq(user.id, Number(authUserId)))
    .get();
  if (!userRow || userRow.disabledAt) return "ended";
  const id = session.get("id");
  if (id) {
    const store = createSessionStore(db);
    const login = store.findBySessionId(id);
    if (login) {
      if (login.revokedAt || login.expiresAt.getTime() <= Date.now() || login.userId !== Number(authUserId)) return "ended";
      // The cookie's login time still decides "log out everywhere": a copy of the
      // kept session's cookie from before a password change carries the old time
      // and ends, while the live cookie was re-stamped by `endOtherSessions`.
      const loginAt = Number(session.get("loginAt") ?? 0);
      if (userRow.validAfter && loginAt < userRow.validAfter.getTime()) return "ended";
      store.touch(login.id);
      return "ok";
    }
  }
  const loginAt = Number(session.get("loginAt") ?? 0);
  if (userRow.validAfter && loginAt < userRow.validAfter.getTime()) return "ended";
  if (!(Date.now() - loginAt < MAX_SESSION_AGE_MS)) return "ended";
  if (id && db.select({ id: revokedSession.sessionId }).from(revokedSession).where(eq(revokedSession.sessionId, id)).get()) return "ended";
  return "ok";
}

/** Ends one session for good (logout), so a copy of its cookie stops working too. */
export function revokeSession(db: BetterSQLite3Database<any>, sessionId: string): void {
  createSessionStore(db).revokeBySessionId(sessionId);
  const now = Date.now();
  db.insert(revokedSession)
    .values({ sessionId, revokedAt: new Date(now) })
    .onConflictDoNothing()
    .run();
  // Older rows can't match a live session any more (MAX_SESSION_AGE_MS).
  db.delete(revokedSession)
    .where(lt(revokedSession.revokedAt, new Date(now - MAX_SESSION_AGE_MS - 60 * 60_000)))
    .run();
}

/**
 * Ends every other login of the user (after their password changed): cookies
 * from before now stop counting. The caller's own session, if it's theirs,
 * carries on: its login time moves up to the cut-off.
 */
export function endOtherSessions(db: BetterSQLite3Database<any>, session: TypedSession, userId: number): void {
  const now = Date.now();
  db.update(user)
    .set({ sessionsValidAfter: new Date(now) })
    .where(eq(user.id, userId))
    .run();
  const own = session.get("authUserId") === String(userId);
  createSessionStore(db).revokeAllForUser(userId, own ? session.get("id") : undefined);
  if (own) session.set("loginAt", String(now));
}

/**
 * Login facts for policy step-up conditions (module-host IAM's `when`): when the
 * login completed, whether it completed a second factor, and whether the account's
 * email ownership was proved. Structurally module-host's `Caller["auth"]`.
 */
export interface AuthFacts {
  authenticatedAt?: number;
  mfa?: boolean;
  emailVerified?: boolean;
}

/**
 * The facts for this session, read from its DB row (login time) and the account
 * (email proved), plus the second-factor marker stamped into the session at login.
 * Undefined when the session has no login.
 */
export function authFactsOf(db: BetterSQLite3Database<any>, session: TypedSession): AuthFacts | undefined {
  const authUserId = session.get("authUserId");
  if (authUserId === undefined) return undefined;
  const userId = Number(authUserId);
  const row = db.select({ emailVerifiedAt: user.emailVerifiedAt }).from(user).where(eq(user.id, userId)).get();
  const id = session.get("id");
  const login = id ? createSessionStore(db).findBySessionId(id) : undefined;
  const loginAt = Number(session.get("loginAt") ?? 0);
  return {
    authenticatedAt: login?.authAt.getTime() ?? (loginAt || undefined),
    mfa: session.get("authMfa") === "1",
    emailVerified: row?.emailVerifiedAt != null,
  };
}

/** Self-service actions an app's authorizer may deny (e.g. module-host IAM, as deny-only rules). Lock and logout are never checked. */
export const SELF_SERVICE_ACTIONS = [
  "vault:registerPasskey",
  "vault:setRecoveryKey",
  "vault:changePassphrase",
  "vault:removeMethod",
  "auth:changePassword",
  "auth:changeEmail",
  "auth:createApiToken",
] as const;
export type SelfServiceAction = (typeof SELF_SERVICE_ACTIONS)[number];

/** Optional hook on the auth/vault routes: return false to refuse a self-service action (403). */
export type SelfServiceAuthorizer = (caller: { userId: number; sessionId: string; auth?: AuthFacts }, action: SelfServiceAction) => boolean | Promise<boolean>;
