/**
 * A module-host host for module tests: in-memory SQLite with vault-service's
 * `user` table, every module's migrations applied, and users whose vaults can
 * be unlocked and locked. Calls go through `host.client(contract)` as a given
 * user, the same path in-process callers take.
 *
 * Module routes (`ctx.routes`) are served by `host.routes`; register them on
 * a Fastify app and send `x-test-user: 3` (and `x-test-org: 1`) to call as
 * that user. Routes needing the vault need `unlock(3)` first.
 */
import { createLegacyScope, createVaultScope, deriveScopeKeys, generateDek, type VaultHandle } from "@hakeee/vault-service";
import { createServerHost, type AnyServerModule } from "@hakeee/module-host/server";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";

export interface TestCaller {
  userId: number;
  sessionId: string;
  orgId?: number;
}

/** The caller a route test names in its headers (`x-test-user`). */
const testCaller = (headers: Record<string, string | string[] | undefined>) => {
  const userId = Number(headers["x-test-user"]);
  return Number.isInteger(userId) && userId > 0 ? { userId, sessionId: `s-${userId}` } : undefined;
};

export function createTestHost(
  modules: readonly AnyServerModule[],
  options: {
    users?: number;
    authorize?: Parameters<typeof createServerHost>[0]["authorize"];
    /** Who's around, for module `schedules` (`host.jobs.runDue()` enqueues them). */
    activeCallers?: Parameters<typeof createServerHost>[0]["activeCallers"];
    onOperation?: Parameters<typeof createServerHost>[0]["onOperation"];
    /** The job queue's clock, for tests with a fake one (`now: () => clock`). */
    now?: () => number;
  } = {},
) {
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
    requireVault: (request, reply) => {
      const caller = testCaller(request.headers);
      const vault = caller && vaultFor(caller.sessionId);
      if (caller && vault) return { ...caller, vault };
      return void reply.code(caller ? 423 : 401).send({ error: caller ? "vault locked" : "login required" });
    },
    requireCaller: (request, reply) => testCaller(request.headers) ?? void reply.code(401).send({ error: "login required" }),
    // Orgs on, so the boot guard checks that every table has org_id (or is declared global).
    orgs: { resolve: (request) => (request.headers["x-test-org"] ? Number(request.headers["x-test-org"]) : undefined) },
    ...(options.authorize ? { authorize: options.authorize } : {}),
    ...(options.activeCallers ? { activeCallers: options.activeCallers } : {}),
    ...(options.onOperation ? { onOperation: options.onOperation } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  host.migrate();
  return {
    host,
    db,
    sqlite,
    /** User `n`'s caller, optionally acting in an org (as the host's `orgs.resolve` would set it). */
    as(userId: number, orgId?: number): TestCaller {
      return orgId === undefined ? { userId, sessionId: `s-${userId}` } : { userId, sessionId: `s-${userId}`, orgId };
    },
    /** Unlocks the user's vault. */
    unlock(userId: number) {
      if (!deks.has(userId)) deks.set(userId, generateDek());
      unlocked.add(userId);
    },
    lock(userId: number) {
      unlocked.delete(userId);
    },
  };
}
