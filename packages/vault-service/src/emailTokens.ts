import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { and, eq, gt, isNull, lt } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { userEmailToken } from "./schema.js";

export type EmailTokenKind = "reset" | "verify" | "change-email" | "login";

/** Default lifetimes: a login link works 15 minutes (it *is* a login), reset/change an hour, verification a day. */
export const EMAIL_TOKEN_MINUTES: Record<EmailTokenKind, number> = { reset: 60, verify: 24 * 60, "change-email": 60, login: 15 };

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * One-time links sent to an email address (password reset, email verification,
 * email change). Only the token's hash is stored. Issuing a token of a kind
 * revokes that person's earlier open tokens of the same kind.
 */
export function createEmailTokenStore(db: BetterSQLite3Database<any>) {
  return {
    issue(userId: number, kind: EmailTokenKind, options: { newEmail?: string; minutes?: number } = {}): { token: string; expiresAt: Date } {
      const token = randomBytes(32).toString("base64url");
      const now = new Date();
      const expiresAt = new Date(now.getTime() + (options.minutes ?? EMAIL_TOKEN_MINUTES[kind]) * 60_000);
      db.transaction((tx) => {
        // Retention: this person's links older than a month past expiry are deleted
        // (they carry a plaintext new address on change-email rows); opportunistic,
        // on issue, indexed by user.
        tx.delete(userEmailToken)
          .where(and(eq(userEmailToken.userId, userId), lt(userEmailToken.expiresAt, new Date(Date.now() - 30 * 86_400_000))))
          .run();
        tx.update(userEmailToken)
          .set({ revokedAt: now })
          .where(and(eq(userEmailToken.userId, userId), eq(userEmailToken.kind, kind), isNull(userEmailToken.usedAt), isNull(userEmailToken.revokedAt)))
          .run();
        tx.insert(userEmailToken)
          .values({ userId, kind, tokenHash: hashToken(token), newEmail: options.newEmail ?? null, createdAt: now, expiresAt })
          .run();
      });
      return { token, expiresAt };
    },

    /** The open token behind a link (unused, unrevoked, unexpired), or undefined. */
    find(token: string): { id: number; userId: number; kind: EmailTokenKind; newEmail: string | null; expiresAt: Date } | undefined {
      const row = db
        .select()
        .from(userEmailToken)
        .where(eq(userEmailToken.tokenHash, hashToken(token)))
        .get();
      if (!row || row.usedAt || row.revokedAt || row.expiresAt.getTime() <= Date.now()) return undefined;
      return { id: row.id, userId: row.userId, kind: row.kind as EmailTokenKind, newEmail: row.newEmail, expiresAt: row.expiresAt };
    },

    /**
     * Uses the token up. False when already used/revoked/expired (expiry rechecked
     * here, not just at find: handlers do async work — policy checks, hashing —
     * between the two, and a slow checker must not carry a link past its expiry).
     * Consume first, then apply.
     */
    consume(id: number): boolean {
      const done = db
        .update(userEmailToken)
        .set({ usedAt: new Date() })
        .where(and(eq(userEmailToken.id, id), isNull(userEmailToken.usedAt), isNull(userEmailToken.revokedAt), gt(userEmailToken.expiresAt, new Date())))
        .returning({ id: userEmailToken.id })
        .all();
      return done.length > 0;
    },

    revokeAll(userId: number, kind?: EmailTokenKind): void {
      db.update(userEmailToken)
        .set({ revokedAt: new Date() })
        .where(
          kind
            ? and(eq(userEmailToken.userId, userId), eq(userEmailToken.kind, kind), isNull(userEmailToken.usedAt), isNull(userEmailToken.revokedAt))
            : and(eq(userEmailToken.userId, userId), isNull(userEmailToken.usedAt), isNull(userEmailToken.revokedAt)),
        )
        .run();
    },

    /** Everything about the account (erasure). */
    removeAll(userId: number): void {
      db.delete(userEmailToken).where(eq(userEmailToken.userId, userId)).run();
    },
  };
}

export type EmailTokenStore = ReturnType<typeof createEmailTokenStore>;
