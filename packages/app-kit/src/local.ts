/**
 * No login: one person, on their own machine, on a database file that stays. For developing an app and trying it out; it refuses
 * to start in production. Anyone who can reach the port is that person, so listen on 127.0.0.1 only.
 */
import secureSession from "@fastify/secure-session";
import { OperationError } from "@hakeee/module-host";
import { isProduction, sessionCookie } from "@hakeee/module-host/kit";
import {
  createAccountStore,
  createAuthRoutes,
  createRequireAuth,
  createRequireCaller,
  createRequireVault,
  createSessionCache,
  createVaultRoutes,
  migrateVaultService,
  SELF_SERVICE_ACTIONS,
  user,
} from "@hakeee/vault-service";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { AccountsConfig } from "./config.js";
import type { Identity } from "./identity.js";

const noneMode = { placeholderEmail: "local@app.internal", placeholderDisplayName: "Me" };

/** `name`: the app's, as passkeys show it. The person is the root account, whatever IAM_ROOT_EMAIL says. */
export function localIdentity(config: AccountsConfig, { name, env = process.env }: { name: string; env?: NodeJS.ProcessEnv }): Identity {
  if (isProduction(env)) throw new Error("running without a login is for development only: use accountsIdentity in production");
  const sqlite = new Database(config.databasePath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite);
  migrateVaultService(db);
  // The gates take the first account there is. One with a real person's email means this database belongs to an install with logins.
  const [first] = db.select({ email: user.email }).from(user).orderBy(user.id).limit(1).all();
  if (first && first.email !== noneMode.placeholderEmail) {
    sqlite.close();
    throw new Error("this database has real accounts: running it without a login would let anyone in as the first of them");
  }
  if (!first) db.insert(user).values({ displayName: noneMode.placeholderDisplayName, email: noneMode.placeholderEmail, createdAt: new Date() }).run();

  const sessionCache = createSessionCache(config.vaultIdleMs);
  const origin = config.origins[0]!;
  const webauthn = { origin, rpID: new URL(origin).hostname, rpName: name };
  return {
    kind: "local",
    sqlite,
    accounts: createAccountStore(db, { sessionCache }),
    rootEmail: noneMode.placeholderEmail,
    eraseAccount: async () => {
      throw new OperationError(409, "there is only one account here: delete the database instead");
    },
    filesDir: config.filesDir,
    host: {
      requireCaller: createRequireCaller({ db, mode: "none", noneMode }),
      requireVault: createRequireVault(sessionCache),
      vaultFor: (sessionId) => sessionCache.peekVault(sessionId),
      vaultEvents: (listener) => sessionCache.onChange(listener),
      activeCallers: () => sessionCache.unlockedSessions(),
      extraActions: SELF_SERVICE_ACTIONS.map((action) => ({ action, kind: "self-service" as const })),
    },
    systemSession: () => "system",
    mount: async (app, { iam }) => {
      await app.register(secureSession, { key: Buffer.from(config.sessionSecret, "hex"), ...sessionCookie(config.secure) });
      const sweep = sessionCache.startSweep();
      app.addHook("onClose", async () => clearInterval(sweep));
      const authorize = (caller: Parameters<typeof iam.authorize>[0], action: string) => iam.authorize(caller, action);
      await app.register(createAuthRoutes({ db, mode: "none", postLoginRedirectUrl: origin, webOrigins: config.origins, sessionCache }), { prefix: "/auth" });
      await app.register(
        async (scope) => {
          scope.addHook("onRequest", createRequireAuth("none", { db, origins: config.origins }));
          await scope.register(createVaultRoutes({ db, mode: "none", webauthn, noneMode, sessionCache, webOrigins: config.origins, authorize }));
        },
        { prefix: "/vault" },
      );
    },
    protect: (scope) => void scope.addHook("onRequest", createRequireAuth("none", { db, origins: config.origins })),
  };
}
