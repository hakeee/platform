/**
 * Auth demo API: TWO vault-service realms in one process, teaching the shape
 * a real deployment uses:
 *
 *   staff realm   (this file's `staffApp`, port 5181)
 *     vault-service #1 (closed signup, bootstrap owner, MFA + passkeys)
 *     + module-host with IAM + portal. Staff only.
 *
 *   client realm  (this file's `clientApp`, port 5182)
 *     vault-service #2 (its own database + session secret, password accounts
 *     provisioned by staff) + the portal's client routes. Clients only.
 *
 * The Vite dev server (5191) proxies both, so the browser sees one origin.
 * In production the two realms would typically be separate processes (and
 * often subdomains: app.example.com vs account.example.com) — the wiring
 * is identical, only the mounts move. Secrets come from the environment in
 * a real deployment; here they are generated per boot (restart = fresh DB).
 *
 * Run: pnpm --filter @hakeee/auth-demo dev
 */
import secureSession from "@fastify/secure-session";
import websocket from "@fastify/websocket";
import { createIam } from "@hakeee/module-host/iam/server";
import { createServerHost } from "@hakeee/module-host/server";
import { createPortalServer } from "@hakeee/module-portal/server";
import { portalContract } from "@hakeee/module-portal/contract";
import {
  callerOfSession,
  createAccountStore,
  createAuthRoutes,
  createRequireAuth,
  createRequireCaller,
  createRequireVault,
  createSessionCache,
  createVaultRoutes,
  migrateVaultService,
  SELF_SERVICE_ACTIONS,
} from "@hakeee/vault-service";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import Fastify from "fastify";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { DEMO_CLIENTS } from "../src/clients.js";

// PORT (devhost gives one) is the web server's; the staff and client APIs take the ports after it.
const STAFF_PORT = Number(process.env.AUTH_DEMO_STAFF_PORT ?? (process.env.PORT ? Number(process.env.PORT) + 1 : 5181));
const CLIENT_PORT = Number(process.env.AUTH_DEMO_CLIENT_PORT ?? (process.env.PORT ? Number(process.env.PORT) + 2 : 5182));
const WEB_ORIGIN = process.env.AUTH_DEMO_WEB_ORIGIN ?? process.env.DEVHOST_URL ?? `http://localhost:${process.env.PORT ?? 5191}`;
const OWNER_EMAIL = "owner@example.com";

/**
 * A dev secret as hex (openssl rand -hex 32): from the environment when set,
 * ephemeral (with a warning) when not — except in production, where an unset
 * secret refuses to start rather than silently minting a throwaway key.
 */
function secretBytes(envName: string): Buffer {
  const fromEnv = process.env[envName];
  if (fromEnv) return Buffer.from(fromEnv, "hex");
  if (process.env.NODE_ENV === "production") throw new Error(`[auth-demo] ${envName} must be set in production (openssl rand -hex 32)`);
  console.warn(`[auth-demo] ${envName} unset: generating an ephemeral secret (sessions won't survive a restart)`);
  return randomBytes(32);
}

const STAFF_SESSION_KEY = secretBytes("SESSION_SECRET");
const CLIENT_SESSION_KEY = secretBytes("CLIENT_SESSION_SECRET");
const MFA_KEY = secretBytes("MFA_KEY");
// The realms' separation rests on these being different keys: refuse a config that merges them.
if (STAFF_SESSION_KEY.equals(CLIENT_SESSION_KEY) || STAFF_SESSION_KEY.equals(MFA_KEY) || CLIENT_SESSION_KEY.equals(MFA_KEY)) {
  throw new Error("[auth-demo] SESSION_SECRET, CLIENT_SESSION_SECRET and MFA_KEY must be three distinct secrets");
}

/** Behind a reverse proxy, the proxy must be trusted for request.ip (the login limiter buckets) to be the client's. */
const TRUST_PROXY = process.env.AUTH_DEMO_TRUST_PROXY === "true";

const webauthn = { rpID: "localhost", rpName: "Auth demo", origin: WEB_ORIGIN };
const auditLog = (where: string) => (event: { action: string; outcome: string; userId?: number; detail?: string }) =>
  console.log(`[audit:${where}]`, event.action, event.outcome, event.userId ?? "", event.detail ?? "");

// --- client realm (vault-service #2): client accounts, its own database -------------------

const clientSqlite = new Database(":memory:");
const clientDb = drizzle(clientSqlite);
migrateVaultService(clientDb);
const clientSessionCache = createSessionCache(30 * 60 * 1000);
clientSessionCache.startSweep();
const clientAccounts = createAccountStore(clientDb);

/**
 * Client-realm account id → portal subject ref, fixed when the account is
 * provisioned. A real app derives this from its own records (keyed by the
 * account id it issued) — never by matching the account's *current* email,
 * which the client controls and could change to someone else's address.
 */
const clientSubjectByAccount = new Map<number, string>();

// Seed one client account (Anna). Staff-provisioned, temporary password:
// her first login must change it (mustChangePassword, set by accounts.create).
// Awaited before listen: the portal's subjectsOf reads the mapping per request.
const annaSeed = await clientAccounts.create({ email: "anna@example.com", password: "client-temp-1", displayName: "Anna Novak" });
if ("id" in annaSeed) {
  const annaClient = DEMO_CLIENTS.find((c) => c.email === "anna@example.com");
  if (annaClient) clientSubjectByAccount.set(annaSeed.id, `client:${annaClient.id}`);
  console.log("[auth-demo] seeded client account anna@example.com (temporary password: client-temp-1)");
}

// --- staff realm (vault-service #1 + module-host): its own database ------------------------

const staffSqlite = new Database(":memory:");
const staffDb = drizzle(staffSqlite);
migrateVaultService(staffDb); // vault tables first: module-host tables reference user.id
const staffSessionCache = createSessionCache(30 * 60 * 1000);
staffSessionCache.startSweep();

const staffAccounts = createAccountStore(staffDb, {
  sessionCache: staffSessionCache,
  onAccountEvent: (e) => console.log("[account]", e.action, e.targetUserId, e.outcome),
});

// The magic link a portal invite "emails": captured per-request (AsyncLocalStorage, so
// concurrent sends can't cross-wire) so the demo can show it (never do this in an app).
const portalLinkCapture = new AsyncLocalStorage<string[]>();

const subjectByClient = (ref: { id: string }) => DEMO_CLIENTS.find((c) => c.id === Number(ref.id));

const iam = createIam({
  accounts: staffAccounts,
  rootEmail: OWNER_EMAIL,
  defaultRoles: ["member"],
  invites: {
    link: (token) => `${WEB_ORIGIN}/invite/${token}`,
    send: async (_call, mail) => console.log(`[invite] for ${mail.email}: ${mail.link}`),
  },
});

const portal = createPortalServer({
  subjects: {
    client: {
      contact: (ref) => {
        const client = subjectByClient(ref);
        return client ? { email: client.email, name: client.name } : null;
      },
      // Deny by default, positively: a password-signed-in client reaches only the
      // subject their account was provisioned for; staff need the IAM permission
      // for what they're doing (a real app checks record access here instead).
      access: async (call, ref, mode) => {
        if (call.sessionId.startsWith("portal-password:")) return clientSubjectByAccount.get(call.userId) === `client:${ref.id}`;
        return iam.authorize(call, mode === "write" ? "portal:invite" : "iam:people");
      },
    },
  },
  sections: {
    profile: {
      label: { en: "Your dog", cs: "Váš pes" },
      items: (ref) => {
        const client = subjectByClient(ref);
        return client ? [{ id: "dog", title: client.dog, body: `${client.breed} — ${client.note}` }] : [];
      },
    },
  },
  actorOf: (orgId) => ({ userId: 1, sessionId: "portal-actor", orgId }),
  deliver: async (_call, message) => {
    console.log(`[portal] link for ${message.subject} → ${message.to}: ${message.url}`);
    portalLinkCapture.getStore()?.push(message.url);
  },
  url: () => `${WEB_ORIGIN}/portal`,
  title: () => "Auth demo",
  passwordAuth: {
    // The client realm's session cookie, checked against the client realm's database.
    caller: async (request) => callerOfSession(clientDb, request),
    subjectsOf: async (caller) => {
      const ref = clientSubjectByAccount.get(caller.userId);
      return ref ? [{ ref, orgId: 1 }] : [];
    },
    access: async (call, ref) => clientSubjectByAccount.get(call.userId) === `client:${ref.id}`,
    loginPath: "/client-login",
    logoutPath: "/client-auth/logout",
  },
});

const staffRequireCaller = createRequireCaller({
  db: staffDb,
  mode: "single",
  noneMode: { placeholderEmail: "local@test.internal" },
});

const host = createServerHost({
  modules: [iam.module, portal],
  db: staffDb as never,
  sharedTables: ["user"],
  vaultFor: (sessionId) => staffSessionCache.peekVault(sessionId),
  requireCaller: staffRequireCaller,
  requireVault: createRequireVault(staffSessionCache, { db: staffDb }),
  authorize: (caller, action, resource) => iam.authorize(caller, action, resource),
  extraActions: SELF_SERVICE_ACTIONS.map((action) => ({ action, kind: "self-service" as const })),
  vaultEvents: (listener) => staffSessionCache.onChange(listener),
  live: { origins: [WEB_ORIGIN] },
});
host.migrate();

// Seed a staff account with an admin-set temporary password (forced change at first login).
// Deliberately NOT at boot: with closed signup + bootstrapEmail, any pre-existing
// account blocks the owner's bootstrap login. It arrives with the owner's first login.
let tempSeeding: Promise<void> | undefined;
async function ensureTempStaff() {
  // One in-flight seed, however many first logins race here; a failure is
  // logged (owner login must not break) and the next login retries.
  tempSeeding ??= (async () => {
    try {
      const created = await staffAccounts.create({ email: "temp@example.com", password: "temporary1", displayName: "Temp Staff" });
      if ("id" in created) {
        // IAM seeds its starter roles lazily on first use; trigger that, then assign.
        await iam.authorize({ userId: created.id, sessionId: "seed" }, "iam:users");
        staffSqlite.prepare("INSERT OR IGNORE INTO iam_user_role (user_id, role, source) VALUES (?, 'member', 'manual')").run(created.id);
        console.log("[auth-demo] seeded staff account temp@example.com (temporary password: temporary1)");
      }
    } catch (error) {
      tempSeeding = undefined;
      console.error("[auth-demo] seeding temp staff failed (will retry on next login)", error);
    }
  })();
  await tempSeeding;
}

// --- staff app: vault-service #1 + host + demo routes --------------------------------------

const staffApp = Fastify({ logger: false, trustProxy: TRUST_PROXY });
await staffApp.register(websocket);
await staffApp.register(secureSession, {
  key: STAFF_SESSION_KEY,
  // Explicit name: the two realms must never share a cookie name (with distinct keys they can't be confused even then).
  cookieName: "session",
  cookie: { path: "/", httpOnly: true, sameSite: "lax", secure: false }, // demo: http://localhost only — secure: true behind https
});
await staffApp.register(
  createAuthRoutes({
    db: staffDb,
    mode: "single",
    signup: "closed",
    bootstrapEmail: OWNER_EMAIL,
    postLoginRedirectUrl: WEB_ORIGIN,
    sessionCache: staffSessionCache,
    onLogin: async (event) => {
      await iam.onLogin(event);
      if (event.created) await ensureTempStaff();
    },
    webOrigins: [WEB_ORIGIN],
    passkeyLogin: { webauthn },
    mfa: {
      key: MFA_KEY,
      issuer: "Auth demo",
      webauthn,
      required: () => false, // flip to true to force two-step login for everyone
    },
    emailTokens: {
      deliver: async (mail) => console.log(`[mail:${mail.kind}] to ${mail.email}: token ${mail.token} (demo console delivery)`),
    },
    onAudit: auditLog("staff"),
    onSecurityEvent: (e) => console.log("[security:staff]", e.kind, e.userId),
  }),
  { prefix: "/auth" },
);

const requireStaff = createRequireAuth("single", { db: staffDb, origins: [WEB_ORIGIN] });
await staffApp.register(async (protected_) => {
  protected_.addHook("onRequest", requireStaff);
  await protected_.register(
    createVaultRoutes({
      db: staffDb,
      mode: "single",
      webauthn,
      noneMode: { placeholderEmail: "local@test.internal", placeholderDisplayName: "Local" },
      sessionCache: staffSessionCache,
      webOrigins: [WEB_ORIGIN],
      onAudit: auditLog("vault"),
      onSecurityEvent: (e) => console.log("[security:vault]", e.kind, e.userId),
    }),
    { prefix: "/vault" },
  );
}, {});
await staffApp.register(host.routes, { prefix: "/m" });

// Demo-only management routes: a staff *session* is necessary but not sufficient —
// every route also resolves the real caller and asks IAM, like a real app's routes must.
await staffApp.register(
  async (demo) => {
    demo.addHook("onRequest", requireStaff);
    /** The logged-in staff caller (replies 401/403 itself), or undefined after replying. */
    const callerOf = (request: Parameters<typeof staffRequireCaller>[0], reply: Parameters<typeof staffRequireCaller>[1]) => staffRequireCaller(request, reply);
    const may = (caller: NonNullable<ReturnType<typeof staffRequireCaller>>, action: string) =>
      iam.authorize({ userId: caller.userId, sessionId: caller.sessionId, ...(caller.auth ? { auth: caller.auth } : {}) }, action);
    demo.get("/clients", async (request, reply) => {
      const caller = callerOf(request, reply);
      if (!caller) return;
      if (!may(caller, "iam:people")) return reply.code(403).send({ error: "not allowed: iam:people" });
      return { clients: DEMO_CLIENTS };
    });
    demo.post<{ Body: { subject: string } }>("/invite", async (request, reply) => {
      const caller = callerOf(request, reply);
      if (!caller) return;
      if (!may(caller, "portal:invite")) return reply.code(403).send({ error: "not allowed: portal:invite" });
      const { subject } = z.object({ subject: z.string() }).parse(request.body);
      const call = { userId: caller.userId, sessionId: caller.sessionId, ...(caller.auth ? { auth: caller.auth } : {}) };
      return portalLinkCapture.run([], async () => {
        const sent = await host.client(portalContract).commands.invite(call, { subject });
        return { ...sent, url: portalLinkCapture.getStore()?.at(-1) };
      });
    });
    demo.get("/client-accounts", async (request, reply) => {
      const caller = callerOf(request, reply);
      if (!caller) return;
      if (!may(caller, "iam:people")) return reply.code(403).send({ error: "not allowed: iam:people" });
      return {
        accounts: (await clientAccounts.list()).map(({ id, email, displayName, createdAt, lastLoginAt, disabled, erased }) => ({
          id,
          email,
          displayName,
          createdAt,
          lastLoginAt,
          disabled,
          erased,
        })),
      };
    });
    demo.post<{ Body: { email: string; password: string; displayName: string } }>("/client-accounts", async (request, reply) => {
      const caller = callerOf(request, reply);
      if (!caller) return;
      if (!may(caller, "iam:users")) return reply.code(403).send({ error: "not allowed: iam:users" });
      const body = z.object({ email: z.email(), password: z.string().min(8), displayName: z.string().min(1) }).parse(request.body);
      const created = await clientAccounts.create(body);
      if ("error" in created)
        return reply.code(409).send({ error: created.error === "email-taken" ? "that email already has a client account" : created.reason });
      // Fixed at provisioning: a known demo client maps to their subject; other
      // accounts get no portal subject until the app derives one from its records.
      const known = DEMO_CLIENTS.find((c) => c.email.toLowerCase() === body.email.toLowerCase());
      if (known) clientSubjectByAccount.set(created.id, `client:${known.id}`);
      return { id: created.id };
    });
  },
  { prefix: "/demo" },
);

// --- client app: vault-service #2 + the portal's client routes ------------------------------

const clientApp = Fastify({ logger: false, trustProxy: TRUST_PROXY });
await clientApp.register(secureSession, {
  key: CLIENT_SESSION_KEY,
  cookieName: "client_session",
  cookie: { path: "/", httpOnly: true, sameSite: "lax", secure: false }, // demo: http://localhost only — secure: true behind https
});
await clientApp.register(
  createAuthRoutes({
    db: clientDb,
    mode: "single",
    signup: "closed", // staff provisions client accounts; no public registration
    postLoginRedirectUrl: `${WEB_ORIGIN}/portal`,
    sessionCache: clientSessionCache,
    webOrigins: [WEB_ORIGIN],
    onAudit: auditLog("client"),
  }),
  // Mounted at /auth on this app; the web dev proxy exposes it as /client-auth
  // on the shared origin (see vite.config.ts), keeping the realms apart.
  { prefix: "/auth" },
);
// The portal's public (client-facing) routes live on the client realm's origin,
// so its session cookie and the password login share one browser context.
// (publicRoutes adds the /portal segment itself, hence the root prefix.)
await clientApp.register(host.publicRoutes, { prefix: "/" });

await staffApp.listen({ port: STAFF_PORT, host: "127.0.0.1" });
await clientApp.listen({ port: CLIENT_PORT, host: "127.0.0.1" });
console.log(`[auth-demo] staff API on http://localhost:${STAFF_PORT}, client realm on http://localhost:${CLIENT_PORT}, web ${WEB_ORIGIN}`);
console.log("[auth-demo] first staff login as owner@example.com creates the owner account (any password ≥ 8 chars, then confirm it by logging in again)");
