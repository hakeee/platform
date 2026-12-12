import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { user, userApiToken } from "./schema.js";

export interface ApiTokenInfo {
  id: number;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const TOKEN_PREFIX = "hake_";

/**
 * API tokens: personal access tokens for people, the only login for service
 * accounts. Only the token's hash is stored; the token (`hake_…`) is shown once.
 * A token authenticates as its user (IAM roles decide what it may do) and has no
 * vault session, so token callers reach `vault: false` operations only.
 */
export function createApiTokenStore(db: BetterSQLite3Database<any>) {
  return {
    create(userId: number, input: { name: string; expiresDays?: number }): { id: number; token: string; expiresAt: Date | null } {
      if (input.expiresDays !== undefined && (!Number.isInteger(input.expiresDays) || input.expiresDays <= 0)) {
        throw new Error("expiresDays must be a positive whole number of days");
      }
      const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
      const now = new Date();
      const expiresAt = input.expiresDays ? new Date(now.getTime() + input.expiresDays * 86_400_000) : null;
      // Retention: this person's tokens that are already dead (revoked, or expired
      // over a month ago) are deleted on mint. Live tokens are never pruned.
      const cutoff = new Date(Date.now() - 30 * 86_400_000);
      db.delete(userApiToken)
        .where(and(eq(userApiToken.userId, userId), or(lt(userApiToken.revokedAt, cutoff), lt(userApiToken.expiresAt, cutoff))))
        .run();
      const row = db
        .insert(userApiToken)
        .values({ userId, name: input.name, tokenHash: hashToken(token), createdAt: now, expiresAt })
        .returning({ id: userApiToken.id })
        .get();
      return { id: row.id, token, expiresAt };
    },

    list(userId: number): ApiTokenInfo[] {
      return db
        .select()
        .from(userApiToken)
        .where(eq(userApiToken.userId, userId))
        .orderBy(desc(userApiToken.id))
        .all()
        .filter((row) => !row.revokedAt && !(row.expiresAt && row.expiresAt.getTime() <= Date.now()))
        .map((row) => ({
          id: row.id,
          name: row.name,
          createdAt: row.createdAt.toISOString(),
          lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
          expiresAt: row.expiresAt?.toISOString() ?? null,
        }));
    },

    /** Revokes a token (only its owner's row can be revoked through here). True when a row was there. */
    revoke(id: number, userId: number): boolean {
      const done = db
        .update(userApiToken)
        .set({ revokedAt: new Date() })
        .where(and(eq(userApiToken.id, id), eq(userApiToken.userId, userId), isNull(userApiToken.revokedAt)))
        .returning({ id: userApiToken.id })
        .all();
      return done.length > 0;
    },

    /** Revokes every token of a user (account disabled/erasure paths call this via the rows' own lifetimes). */
    revokeAll(userId: number): void {
      db.update(userApiToken)
        .set({ revokedAt: new Date() })
        .where(and(eq(userApiToken.userId, userId), isNull(userApiToken.revokedAt)))
        .run();
    },

    removeAll(userId: number): void {
      db.delete(userApiToken).where(eq(userApiToken.userId, userId)).run();
    },

    /**
     * Who a bearer token belongs to, when it is live: exists, not revoked, not
     * expired, account not disabled. Touches `last_used_at` throttled, like sessions.
     */
    authenticate(token: string): { userId: number; tokenId: number } | undefined {
      if (!token.startsWith(TOKEN_PREFIX)) return undefined;
      const row = db
        .select()
        .from(userApiToken)
        .where(eq(userApiToken.tokenHash, hashToken(token)))
        .get();
      if (!row || row.revokedAt || (row.expiresAt && row.expiresAt.getTime() <= Date.now())) return undefined;
      const owner = db.select({ disabledAt: user.disabledAt }).from(user).where(eq(user.id, row.userId)).get();
      if (!owner || owner.disabledAt) return undefined;
      if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() >= 60_000) {
        db.update(userApiToken).set({ lastUsedAt: new Date() }).where(eq(userApiToken.id, row.id)).run();
      }
      return { userId: row.userId, tokenId: row.id };
    },
  };
}

export type ApiTokenStore = ReturnType<typeof createApiTokenStore>;

/**
 * A `requireCaller`-shaped gate for API tokens, for apps serving machine callers:
 * reads `Authorization: Bearer hake_…`, and when the header is present but the
 * token isn't live, replies 401 itself. Without the header it returns undefined
 * and says nothing, so the app can fall through to the cookie caller:
 *
 * ```ts
 * const cookie = createRequireCaller({ db, mode, noneMode });
 * const token = createRequireApiTokenCaller(db);
 * host requireCaller: (req, rep) => token(req, rep) ?? cookie(req, rep)
 * ```
 *
 * The caller it returns has no vault session (`token:<id>`): IAM roles still
 * apply, and `vault: false` operations run; vault operations answer locked.
 */
export function createRequireApiTokenCaller(db: BetterSQLite3Database<any>) {
  const store = createApiTokenStore(db);
  return function requireApiTokenCaller(request: FastifyRequest, reply: FastifyReply) {
    const header = request.headers.authorization;
    if (!header?.startsWith("Bearer ")) return undefined;
    const found = store.authenticate(header.slice("Bearer ".length).trim());
    if (!found) {
      reply.code(401).send({ error: "invalid or expired token" });
      return undefined;
    }
    return { userId: found.userId, sessionId: `token:${found.tokenId}` };
  };
}
