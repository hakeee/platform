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
  user,
} from "@hakeee/vault-service";
import { eq } from "drizzle-orm";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import Fastify from "fastify";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { DEMO_CLIENTS } from "../src/clients.js";

const STAFF_PORT = Number(process.env.AUTH_DEMO_STAFF_PORT ?? 5181);
const CLIENT_PORT = Number(process.env.AUTH_DEMO_CLIENT_PORT ?? 5182);
const WEB_ORIGIN = process.env.AUTH_DEMO_WEB_ORIGIN ?? "http://localhost:5191";
const OWNER_EMAIL = "owner@example.com";

/** A dev secret as hex (openssl rand -hex 32): from the environment when set, ephemeral (with a warning) when not. */
function secretBytes(envName: string): Buffer {
  const fromEnv = process.env[envName];
  if (fromEnv) return Buffer.from(fromEnv, "hex");
  console.warn(`[auth-demo] ${envName} unset: generating an ephemeral secret (sessions won't survive a restart)`);
  return randomBytes(32);
}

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

// Seed one client account (Anna). Staff-provisioned, temporary password:
// her first login must change it (mustChangePassword, set by accounts.create).
void clientAccounts.create({ email: "anna@example.com", password: "client-temp-1", displayName: "Anna Novak" }).then((r) => {
  if ("id" in r) console.log("[auth-demo] seeded client account anna@example.com (temporary password: client-temp-1)");
});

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

// The magic link a portal invite "emails": captured so the demo can show it (never do this in an app).
let lastPortalLink: string | undefined;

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
      // Staff may act on any client (demo simplification — a real app checks record
      // access here); a password-signed-in client may only reach their own records.
      access: async (call, ref) => {
        if (!call.sessionId.startsWith("portal-password:")) return true;
        const account = (await clientAccounts.list()).find((a) => a.id === call.userId);
        return account?.email === subjectByClient(ref)?.email;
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
    lastPortalLink = message.url;
    console.log(`[portal] link for ${message.subject} → ${message.to}: ${message.url}`);
  },
  url: () => `${WEB_ORIGIN}/portal`,
  title: () => "Auth demo",
  passwordAuth: {
    // The client realm's session cookie, checked against the client realm's database.
    caller: async (request) => callerOfSession(clientDb, request),
    subjectsOf: async (caller) => {
      const account = (await clientAccounts.list()).find((a) => a.id === caller.userId);
      return DEMO_CLIENTS.filter((c) => c.email === account?.email).map((c) => ({ ref: `client:${c.id}`, orgId: 1 }));
    },
    loginPath: "/client-login",
  },
});

const host = createServerHost({
  modules: [iam.module, portal],
  db: staffDb as never,
  sharedTables: ["user"],
  vaultFor: (sessionId) => staffSessionCache.getVault(sessionId),
  requireCaller: createRequireCaller({
    db: staffDb,
    mode: "single",
    noneMode: { placeholderEmail: "local@test.internal" },
  }),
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
let tempSeeded = false;
async function ensureTempStaff() {
  if (tempSeeded) return;
  tempSeeded = true;
  const created = await staffAccounts.create({ email: "temp@example.com", password: "temporary1", displayName: "Temp Staff" });
  if ("id" in created) {
    // IAM seeds its starter roles lazily on first use; trigger that, then assign.
    await iam.authorize({ userId: created.id, sessionId: "seed" }, "iam:users");
    staffSqlite.prepare("INSERT OR IGNORE INTO iam_user_role (user_id, role, source) VALUES (?, 'member', 'manual')").run(created.id);
    console.log("[auth-demo] seeded staff account temp@example.com (temporary password: temporary1)");
  }
}

// --- staff app: vault-service #1 + host + demo routes --------------------------------------

const staffApp = Fastify({ logger: false });
await staffApp.register(websocket);
await staffApp.register(secureSession, {
  key: secretBytes("SESSION_SECRET"),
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
      key: secretBytes("MFA_KEY"),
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

// Demo-only management routes (staff session required): the portal link sender and client accounts.
await staffApp.register(
  async (demo) => {
    demo.addHook("onRequest", requireStaff);
    demo.get("/clients", async () => ({ clients: DEMO_CLIENTS }));
    demo.post<{ Body: { subject: string } }>("/invite", async (request, reply) => {
      const { subject } = z.object({ subject: z.string() }).parse(request.body);
      const owner = staffDb.select({ id: user.id }).from(user).where(eq(user.email, OWNER_EMAIL)).get();
      if (!owner) return reply.code(409).send({ error: "the owner hasn't signed in yet (first login creates the account)" });
      const sent = await host.client(portalContract).commands.invite({ userId: owner.id, sessionId: "demo-invite" }, { subject });
      return { ...sent, url: lastPortalLink };
    });
    demo.get("/client-accounts", async () => ({
      accounts: (await clientAccounts.list()).map(({ id, email, displayName, createdAt, lastLoginAt, disabled, erased }) => ({
        id,
        email,
        displayName,
        createdAt,
        lastLoginAt,
        disabled,
        erased,
      })),
    }));
    demo.post<{ Body: { email: string; password: string; displayName: string } }>("/client-accounts", async (request, reply) => {
      const body = z.object({ email: z.email(), password: z.string().min(8), displayName: z.string().min(1) }).parse(request.body);
      const created = await clientAccounts.create(body);
      if ("error" in created)
        return reply.code(409).send({ error: created.error === "email-taken" ? "that email already has a client account" : created.reason });
      return { id: created.id };
    });
  },
  { prefix: "/demo" },
);

// --- client app: vault-service #2 + the portal's client routes ------------------------------

const clientApp = Fastify({ logger: false });
await clientApp.register(secureSession, {
  key: secretBytes("CLIENT_SESSION_SECRET"),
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
