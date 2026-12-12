import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { and, eq, isNull, lt } from "drizzle-orm";
import { createHash } from "node:crypto";
import { userSession } from "./schema.js";

/**
 * The longest a login lasts, whatever the cookie says. This bound is what lets
 * session rows (and `revoked_session` rows) be pruned safely.
 */
export const MAX_SESSION_AGE_MS = 7 * 24 * 60 * 60_000;

/** What the security page shows about one login: ids and metadata only, never keys. */
export interface SessionInfo {
  id: number;
  current: boolean;
  createdAt: string;
  /** When the login completed (the 7-day cap runs from here). */
  authAt: string;
  lastSeenAt: string;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
}

export const hashSessionId = (sessionId: string) => createHash("sha256").update(sessionId).digest("hex");

/** Touch at most this often while listing/checking, so a request isn't a write per call. */
const TOUCH_MS = 60_000;

/**
 * Server-side login sessions. The encrypted cookie still carries the session data
 * (and the session id the vault cache keys on), but this table is the source of
 * truth for whether a login exists, when it was made, and whether it was revoked —
 * which is what makes listing devices and revoking one of them possible. Rows are
 * created at login (see `createAuthRoutes`), checked in `sessionStatus`, and pruned
 * past expiry plus a grace day (the same bound `revoked_session` rows use).
 */
export function createSessionStore(db: BetterSQLite3Database<any>) {
  const bySessionId = (sessionId: string) =>
    db
      .select()
      .from(userSession)
      .where(eq(userSession.sessionIdHash, hashSessionId(sessionId)))
      .get();

  return {
    /** The row for a session id, revoked or not (session checks need to tell "revoked" from "never recorded"). */
    findBySessionId(sessionId: string) {
      return bySessionId(sessionId);
    },

    /** Records a fresh login. Any earlier row for the same session id is replaced. */
    create(input: { sessionId: string; userId: number; ip?: string | null; userAgent?: string | null; sid?: string | null; authAt?: Date }): void {
      const now = new Date();
      const authAt = input.authAt ?? now;
      db.delete(userSession)
        .where(lt(userSession.expiresAt, new Date(now.getTime() - MAX_SESSION_AGE_MS)))
        .run();
      db.insert(userSession)
        .values({
          sessionIdHash: hashSessionId(input.sessionId),
          sid: input.sid ?? null,
          userId: input.userId,
          createdAt: now,
          authAt,
          lastSeenAt: now,
          expiresAt: new Date(authAt.getTime() + MAX_SESSION_AGE_MS),
          ip: input.ip ?? null,
          userAgent: input.userAgent ?? null,
        })
        .onConflictDoUpdate({
          target: userSession.sessionIdHash,
          set: {
            userId: input.userId,
            sid: input.sid ?? null,
            authAt,
            lastSeenAt: now,
            expiresAt: new Date(authAt.getTime() + MAX_SESSION_AGE_MS),
            revokedAt: null,
          },
        })
        .run();
    },

    /**
     * What this account's recorded logins say about a device: `returning` when
     * it has any login row at all (live or ended, within pruning), `known` when
     * one has the same ip + user-agent. Compared in JS so nulls match nulls.
     * Rows are pruned past expiry + a grace day, so "known" only reaches that far back.
     */
    deviceHistory(userId: number, ip: string | null, userAgent: string | null): { returning: boolean; known: boolean; previousLoginAt: string | null } {
      const rows = db
        .select({ ip: userSession.ip, userAgent: userSession.userAgent, authAt: userSession.authAt })
        .from(userSession)
        .where(eq(userSession.userId, userId))
        .all();
      const previousLoginAt = rows.reduce<Date | null>((latest, r) => (latest === null || r.authAt > latest ? r.authAt : latest), null);
      return {
        returning: rows.length > 0,
        known: rows.some((r) => r.ip === ip && r.userAgent === userAgent),
        previousLoginAt: previousLoginAt?.toISOString() ?? null,
      };
    },

    /** The row for a session id, when it is a live login (not revoked, not expired, same user when given). */
    live(sessionId: string, userId?: number) {
      const row = bySessionId(sessionId);
      if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) return undefined;
      if (userId !== undefined && row.userId !== userId) return undefined;
      return row;
    },

    /** Records activity, throttled: a row seen a minute ago is recent enough for a device list. */
    touch(id: number): void {
      const row = db.select({ lastSeenAt: userSession.lastSeenAt }).from(userSession).where(eq(userSession.id, id)).get();
      if (row && Date.now() - row.lastSeenAt.getTime() >= TOUCH_MS) {
        db.update(userSession).set({ lastSeenAt: new Date() }).where(eq(userSession.id, id)).run();
      }
    },

    /** Moves a login's row to a new session id (rotation at unlock): the old id's hash stops resolving. */
    /** True when a row moved; false when there was none (legacy cookie or a pruned row). */
    rotateId(oldId: string, newId: string): boolean {
      return (
        db
          .update(userSession)
          .set({ sessionIdHash: hashSessionId(newId) })
          .where(eq(userSession.sessionIdHash, hashSessionId(oldId)))
          .run().changes === 1
      );
    },

    /**
     * Ends live logins recorded under an IdP session id (back-channel logout by
     * `sid`, optionally scoped to one user when the token also names them).
     * Returns the distinct users whose logins ended.
     */
    revokeBySid(sid: string, userId?: number): number[] {
      const conditions = [eq(userSession.sid, sid), isNull(userSession.revokedAt)];
      if (userId !== undefined) conditions.push(eq(userSession.userId, userId));
      const revoked = db
        .update(userSession)
        .set({ revokedAt: new Date() })
        .where(and(...conditions))
        .returning({ userId: userSession.userId })
        .all();
      return [...new Set(revoked.map((r) => r.userId))];
    },

    /** Ends one login by its session id (rotation at the next login, logout, admin actions). */
    revokeBySessionId(sessionId: string): void {
      db.update(userSession)
        .set({ revokedAt: new Date() })
        .where(and(eq(userSession.sessionIdHash, hashSessionId(sessionId)), isNull(userSession.revokedAt)))
        .run();
    },

    findById(id: number) {
      return db.select().from(userSession).where(eq(userSession.id, id)).get();
    },

    /** Ends one login by row id, returning its session-id hash so the caller can lock its vault too. */
    revokeById(id: number): { sessionIdHash: string; userId: number } | undefined {
      const row = db.select().from(userSession).where(eq(userSession.id, id)).get();
      if (!row) return undefined;
      db.update(userSession).set({ revokedAt: new Date() }).where(eq(userSession.id, id)).run();
      return { sessionIdHash: row.sessionIdHash, userId: row.userId };
    },

    /** Ends every login of a user except one session id's ("sign out everywhere else", disable, password reset). */
    revokeAllForUser(userId: number, exceptSessionId?: string): void {
      const exceptHash = exceptSessionId !== undefined ? hashSessionId(exceptSessionId) : undefined;
      const rows = db
        .select({ id: userSession.id, sessionIdHash: userSession.sessionIdHash })
        .from(userSession)
        .where(and(eq(userSession.userId, userId), isNull(userSession.revokedAt)))
        .all();
      for (const row of rows)
        if (row.sessionIdHash !== exceptHash) db.update(userSession).set({ revokedAt: new Date() }).where(eq(userSession.id, row.id)).run();
    },

    /** A person's live logins, newest activity first. `currentSessionId` marks this browser's. */
    listForUser(userId: number, currentSessionId?: string): SessionInfo[] {
      const now = Date.now();
      return db
        .select()
        .from(userSession)
        .where(and(eq(userSession.userId, userId), isNull(userSession.revokedAt)))
        .all()
        .filter((row) => row.expiresAt.getTime() > now)
        .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
        .map((row) => ({
          id: row.id,
          current: currentSessionId !== undefined && row.sessionIdHash === hashSessionId(currentSessionId),
          createdAt: row.createdAt.toISOString(),
          authAt: row.authAt.toISOString(),
          lastSeenAt: row.lastSeenAt.toISOString(),
          expiresAt: row.expiresAt.toISOString(),
          ip: row.ip,
          userAgent: row.userAgent,
        }));
    },

    /** Everything about the account (erasure): ids only, the sessions themselves end via sessionsValidAfter. */
    removeAll(userId: number): void {
      db.delete(userSession).where(eq(userSession.userId, userId)).run();
    },
  };
}

export type SessionStore = ReturnType<typeof createSessionStore>;
