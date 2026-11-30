/**
 * A module-host host for module tests: in-memory SQLite with vault-service's
 * `user` table, every module's migrations applied, and users whose vaults can
 * be unlocked and locked. Calls go through `host.client(contract)` as a given
 * user, the same path in-process callers take.
 */
import { createLegacyScope, createVaultScope, deriveScopeKeys, generateDek, type VaultHandle } from "@hakeee/vault-service";
import { createServerHost, type AnyServerModule } from "@hakeee/module-host/server";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";

export interface TestCaller {
  userId: number;
  sessionId: string;
}

/** The org of a test caller made by `as(user, org)`; 0 without one. */
export const testOrgOf = (call: { sessionId: string }) => Number(call.sessionId.match(/-o(\d+)$/)?.[1] ?? 0);

export function createTestHost(modules: readonly AnyServerModule[], options: { users?: number; authorize?: Parameters<typeof createServerHost>[0]["authorize"] } = {}) {
  const sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE user (id INTEGER PRIMARY KEY, display_name TEXT NOT NULL, email TEXT NOT NULL, created_at INTEGER NOT NULL)");
  for (let i = 1; i <= (options.users ?? 3); i++) sqlite.prepare("INSERT INTO user VALUES (?, ?, ?, 0)").run(i, `User ${i}`, `u${i}@example.com`);
  const db = drizzle(sqlite);
  const deks = new Map<number, Buffer>();
  const unlocked = new Set<number>();
  const vaultFor = (sessionId: string): VaultHandle | undefined => {
    const userId = Number(sessionId.split("-")[1]);
    if (!unlocked.has(userId)) return undefined;
    const dek = deks.get(userId)!;
    return { userId, scope: (n: string) => createVaultScope(n, deriveScopeKeys(dek, n)), legacy: createLegacyScope(dek) };
  };
  const host = createServerHost({
    modules,
    db: db as never,
    vaultFor,
    requireVault: (_request, reply) => void reply.code(423).send({ error: "vault locked" }),
    requireCaller: (_request, reply) => void reply.code(401).send({ error: "login required" }),
    ...(options.authorize ? { authorize: options.authorize } : {}),
  });
  host.migrate();
  return {
    host,
    db,
    sqlite,
    /**
     * User `n`'s caller, optionally acting in an org. The org rides in the
     * session id (`s-<user>-o<org>`), since module-host passes handlers only
     * `userId` and `sessionId`; give modules `orgOf: testOrgOf`.
     */
    as(userId: number, orgId?: number): TestCaller {
      return { userId, sessionId: orgId === undefined ? `s-${userId}` : `s-${userId}-o${orgId}` };
    },
    /** Unlocks the user's vault for all their sessions (any org). */
    unlock(userId: number) {
      if (!deks.has(userId)) deks.set(userId, generateDek());
      unlocked.add(userId);
    },
    lock(userId: number) {
      unlocked.delete(userId);
    },
  };
}
