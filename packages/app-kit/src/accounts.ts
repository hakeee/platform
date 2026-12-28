/**
 * Real accounts: vault-service's email and password login with a second step, invites, and each person's vault, on a
 * database file that stays.
 */
import secureSession from "@fastify/secure-session";
import { OperationError } from "@hakeee/module-host";
import { sessionCookie } from "@hakeee/module-host/kit";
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
  userIdentity,
  vaultUnlockMethod,
} from "@hakeee/vault-service";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { AccountsConfig } from "./config.js";
import type { Identity } from "./identity.js";

/** For AUTH_MODE=none, which isn't offered here; the routes ask for it all the same. */
const noneMode = { placeholderEmail: "local@app.internal", placeholderDisplayName: "Me" };

export type AccountsIdentity = Identity & { accounts: ReturnType<typeof createAccountStore> };

/** Whether anyone has an account yet. Before that, opening the address to others lets a stranger make the first one, the owner's. */
export const hasAccounts = ({ sqlite }: Pick<AccountsIdentity, "sqlite">): boolean => !!sqlite.prepare("SELECT 1 FROM user").get();

/** `name`: the app's, as passkeys and authenticator apps show it. */
export function accountsIdentity(config: AccountsConfig, { name }: { name: string }): AccountsIdentity {
  const sqlite = new Database(config.databasePath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema: { user, userIdentity, vaultUnlockMethod } });
  migrateVaultService(db);

  const sessionCache = createSessionCache(config.vaultIdleMs);
  // With the session cache, disabling someone or logging them out everywhere locks their vault right away.
  const accounts = createAccountStore(db, { sessionCache });
  const origin = config.origins[0]!;
  const webauthn = { origin, rpID: new URL(origin).hostname, rpName: name };

  return {
    kind: "accounts",
    sqlite,
    accounts,
    rootEmail: config.rootEmail,
    accountData: (userId) => {
      const row = db.select().from(user).where(eq(user.id, userId)).get();
      return (
        row && {
          displayName: row.displayName,
          email: row.email,
          createdAt: row.createdAt.toISOString(),
          logins: db
            .select({ provider: userIdentity.provider })
            .from(userIdentity)
            .where(eq(userIdentity.userId, userId))
            .all()
            .map((i) => i.provider),
          unlockMethods: db
            .select({ method: vaultUnlockMethod.method, createdAt: vaultUnlockMethod.createdAt })
            .from(vaultUnlockMethod)
            .where(eq(vaultUnlockMethod.userId, userId))
            .all()
            .map((m) => ({ method: m.method, createdAt: m.createdAt.toISOString() })),
        }
      );
    },
    eraseAccount: async (userId, displayName) => {
      const result = await accounts.erase(userId, { displayName });
      if ("error" in result) throw new OperationError(409, `the account can't be erased: ${result.error}`);
    },
    filesDir: config.filesDir,
    host: {
      requireCaller: createRequireCaller({ db, mode: "single", noneMode }),
      requireVault: createRequireVault(sessionCache),
      vaultFor: (sessionId) => sessionCache.peekVault(sessionId),
      vaultEvents: (listener) => sessionCache.onChange(listener),
      activeCallers: () => sessionCache.unlockedSessions(),
      // vault-service's self-service actions, so IAM lists them and policies can deny them.
      extraActions: SELF_SERVICE_ACTIONS.map((action) => ({ action, kind: "self-service" as const })),
    },
    systemSession: () => "system",
    mount: async (app, { iam, audit, mail, canMail }) => {
      await app.register(secureSession, { key: Buffer.from(config.sessionSecret, "hex"), ...sessionCookie(config.secure) });
      const sweep = sessionCache.startSweep();
      app.addHook("onClose", async () => clearInterval(sweep));

      await app.register(
        createAuthRoutes({
          db,
          mode: "single",
          postLoginRedirectUrl: origin,
          webOrigins: config.origins,
          sessionCache,
          // Closed: only the first account signs itself up; everyone else is invited (Access page). Open: IAM's `defaultRoles` say
          // what new accounts may do.
          signup: config.signup,
          allowOpenSignup: config.signup === "open",
          bootstrapEmail: config.rootEmail,
          onLogin: (event) => iam.onLogin(event),
          authorize: (caller, action) => iam.authorize(caller, action),
          mfa: { key: Buffer.from(config.mfaKey, "hex"), issuer: name, webauthn, required: () => config.mfaRequired },
          deviceCookie: { secure: config.secure },
          passkeyLogin: { webauthn },
          onAudit: audit.onAuth,
          onSecurityEvent: mail.security,
          // Without a mail server the routes answer 404 and the login page says to ask an admin.
          ...(canMail ? { emailTokens: { deliver: mail.link } } : {}),
        }),
        { prefix: "/auth" },
      );
      await app.register(async (scope) => {
        scope.addHook("onRequest", createRequireAuth("single", { db, origins: config.origins }));
        await scope.register(
          createVaultRoutes({
            db,
            mode: "single",
            webauthn,
            noneMode,
            sessionCache,
            webOrigins: config.origins,
            authorize: (caller, action) => iam.authorize(caller, action),
            onAudit: audit.onAuth,
            onSecurityEvent: mail.security,
          }),
          { prefix: "/vault" },
        );
      });
    },
    // Disabled accounts and ended sessions stop here, before any module.
    protect: (scope) => void scope.addHook("onRequest", createRequireAuth("single", { db, origins: config.origins })),
  };
}
