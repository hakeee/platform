import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import secureSession from "@fastify/secure-session";
import Fastify from "fastify";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { hash as argonHash } from "@node-rs/argon2";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock only the WebAuthn-ceremony half of the crypto module, and the
// network-facing half of the oidc module - everything else (the real
// DEK-wrapping round trip, resolveOidcAccount) stays real, so these tests
// exercise the actual route/session/DB wiring without a real
// authenticator or a live IdP.
vi.mock("./crypto/webauthn.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./crypto/webauthn.js")>();
  return {
    ...actual,
    createPasskeyRegistrationChallenge: vi.fn(),
    verifyPasskeyRegistration: vi.fn(),
    createPasskeyAuthenticationChallenge: vi.fn(),
    verifyPasskeyAuthentication: vi.fn(),
  };
});

vi.mock("./auth/oidc.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./auth/oidc.js")>();
  return {
    ...actual,
    createOidcClient: vi.fn(async () => ({}) as never),
    buildAuthorizationRequest: vi.fn(async () => ({
      url: "https://idp.example.com/authorize?state=test-state",
      state: "test-state",
      nonce: "test-nonce",
      codeVerifier: "test-verifier",
    })),
    handleOidcCallback: vi.fn(),
    buildLogoutUrl: vi.fn(() => "https://idp.example.com/session/end?done=1"),
  };
});

import {
  createPasskeyAuthenticationChallenge,
  createPasskeyRegistrationChallenge,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
} from "./crypto/webauthn.js";
import { buildAuthorizationRequest, buildLogoutUrl, createOidcClient, handleOidcCallback } from "./auth/oidc.js";
import { createRequireAuth } from "./requireAuth.js";
import { createRequireCaller } from "./requireCaller.js";
import { createRequireApiTokenCaller } from "./apiTokens.js";
import { createAccountStore } from "./accounts.js";
import { createInviteStore } from "./invites.js";
import { createRequireVault } from "./requireVault.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createInternalRoutes } from "./routes/internal.js";
import { createVaultRoutes } from "./routes/vault.js";
import { migrateVaultService } from "./migrate.js";
import * as schema from "./schema.js";
import { generateDek } from "./crypto/dek.js";
import { wrapDekForPassword } from "./crypto/vault.js";
import { createSessionCache, sessionCacheInternals } from "./sessionCache.js";
import { base32Decode, totpCode, totpStep } from "./auth/totp.js";
import type { AuthMode } from "./auth/mode.js";

const WORKER_SECRET = "test-worker-secret";

function createTestDb() {
  const sqlite = new Database(":memory:");
  const db = drizzle(sqlite, { schema });
  migrateVaultService(db);
  return db;
}

function buildTestApp(
  mode: AuthMode,
  authExtra: Partial<Parameters<typeof createAuthRoutes>[0]> = {},
  vaultExtra: Partial<Parameters<typeof createVaultRoutes>[0]> = {},
  requireAuthExtra: Partial<Parameters<typeof createRequireAuth>[1]> = {},
) {
  const db = createTestDb();
  const sessionCache = createSessionCache(30 * 60 * 1000);

  const app = Fastify();
  app.register(secureSession, { key: randomBytes(32), cookie: { path: "/" } });

  const requireAuth = createRequireAuth(mode, { db, ...requireAuthExtra });

  app.register(
    createAuthRoutes({
      db,
      mode,
      oidc:
        mode === "oidc"
          ? {
              issuerUrl: "https://idp.example.com",
              clientId: "test-client",
              clientSecret: "test-secret",
              redirectUrl: "http://localhost:3000/auth/oidc/callback",
            }
          : undefined,
      postLoginRedirectUrl: "http://localhost:5173",
      sessionCache,
      ...authExtra,
    }),
    { prefix: "/auth" },
  );
  app.register(createInternalRoutes({ workerSecret: WORKER_SECRET, sessionCache }), { prefix: "/internal" });

  // Stand-in for an app's token-authenticated route (bearer instead of the cookie).
  const requireApiToken = createRequireApiTokenCaller(db);
  app.get("/token-whoami", async (request, reply) => {
    const caller = requireApiToken(request, reply);
    if (!caller) return reply.sent ? reply : reply.code(401).send({ error: "login required" });
    return caller;
  });

  const requireCaller = createRequireCaller({ db, mode, noneMode: { placeholderEmail: "local@test.internal" } });
  const requireVault = createRequireVault(sessionCache);

  app.register(async (protectedRoutes) => {
    protectedRoutes.addHook("onRequest", requireAuth);
    // Stand-ins for an app's own routes: one needing only a login, one the vault.
    protectedRoutes.get("/whoami", async (request, reply) => requireCaller(request, reply));
    protectedRoutes.get("/secret", async (request, reply) => {
      const unlocked = requireVault(request, reply);
      return unlocked && { sessionId: unlocked.sessionId, userId: unlocked.userId };
    });
    protectedRoutes.register(
      createVaultRoutes({
        db,
        mode,
        webauthn: { rpID: "localhost", rpName: "Test App", origin: "http://localhost:5173" },
        noneMode: { placeholderEmail: "local@test.internal", placeholderDisplayName: "Me" },
        sessionCache,
        ...vaultExtra,
      }),
      { prefix: "/vault" },
    );
  });

  return { app, db, sessionCache };
}

describe("mode: none - vault unlock + internal crypto service", () => {
  let app: ReturnType<typeof Fastify>;

  beforeEach(async () => {
    ({ app } = buildTestApp("none"));
    await app.ready();
  });

  it("bootstraps on first unlock, then round-trips a value through /internal", async () => {
    const unlockRes = await app.inject({
      method: "POST",
      url: "/vault/unlock",
      payload: { password: "correct horse battery staple" },
    });

    expect(unlockRes.statusCode).toBe(200);
    const sessionCookie = unlockRes.cookies.find((c: { name: string }) => c.name === "session")!;
    const session = app.decodeSecureSession(sessionCookie.value);
    const sessionId = session?.get("id");
    expect(sessionId).toBeTypeOf("string");

    const plaintext = "a secret note";
    const encryptRes = await app.inject({
      method: "POST",
      url: "/internal/encrypt",
      headers: { "x-worker-secret": WORKER_SECRET },
      payload: { sessionId, plaintext },
    });
    expect(encryptRes.statusCode).toBe(200);

    const decryptRes = await app.inject({
      method: "POST",
      url: "/internal/decrypt",
      headers: { "x-worker-secret": WORKER_SECRET },
      payload: { sessionId, ciphertext: encryptRes.json().ciphertext },
    });
    expect(decryptRes.json().plaintext).toBe(plaintext);
  });

  it("rejects the internal crypto service without the worker secret", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/internal/decrypt",
      payload: { sessionId: "anything", ciphertext: "x" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects the wrong password on a later unlock attempt", async () => {
    await app.inject({ method: "POST", url: "/vault/unlock", payload: { password: "correct horse battery staple" } });
    const res = await app.inject({ method: "POST", url: "/vault/unlock", payload: { password: "wrong password" } });
    expect(res.statusCode).toBe(401);
  });
});

describe("mode: single - login", () => {
  let app: ReturnType<typeof Fastify>;

  beforeEach(async () => {
    ({ app } = buildTestApp("single"));
    await app.ready();
  });

  it("blocks a protected route before login", async () => {
    const res = await app.inject({ method: "GET", url: "/vault/status" });
    expect(res.statusCode).toBe(401);
  });

  it("bootstraps the first login for a new email, then allows the protected route", async () => {
    const loginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "me@example.com", password: "correct horse battery staple" },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = loginRes.cookies.find((c: { name: string }) => c.name === "session")!;

    const res = await app.inject({ method: "GET", url: "/vault/status", cookies: { [cookie.name]: cookie.value } });
    expect(res.statusCode).toBe(200);
  });

  it("logs out and re-locks the protected route", async () => {
    const loginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "me@example.com", password: "correct horse battery staple" },
    });
    const cookie = loginRes.cookies.find((c: { name: string }) => c.name === "session")!;

    const logoutRes = await app.inject({ method: "POST", url: "/auth/logout", cookies: { [cookie.name]: cookie.value } });
    const clearedCookie = logoutRes.cookies.find((c: { name: string }) => c.name === "session")!;

    const statusRes = await app.inject({
      method: "GET",
      url: "/vault/status",
      cookies: { [clearedCookie.name]: clearedCookie.value },
    });
    expect(statusRes.statusCode).toBe(401);
  });
});

describe("mode: single - lock", () => {
  let app: ReturnType<typeof Fastify>;

  beforeEach(async () => {
    ({ app } = buildTestApp("single"));
    await app.ready();
  });

  it("locks the vault but keeps the login", async () => {
    const loginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "me@example.com", password: "correct horse battery staple" },
    });
    let cookie = loginRes.cookies.find((c: { name: string }) => c.name === "session")!;
    const unlockRes = await app.inject({
      method: "POST",
      url: "/vault/unlock",
      cookies: { [cookie.name]: cookie.value },
      payload: { password: "vault passphrase" },
    });
    cookie = unlockRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;

    const lockRes = await app.inject({ method: "POST", url: "/vault/lock", cookies: { [cookie.name]: cookie.value } });
    expect(lockRes.statusCode).toBe(200);
    cookie = lockRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;

    const statusRes = await app.inject({ method: "GET", url: "/vault/status", cookies: { [cookie.name]: cookie.value } });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json()).toMatchObject({ unlocked: false, hasVault: true });

    const relockRes = await app.inject({
      method: "POST",
      url: "/vault/unlock",
      cookies: { [cookie.name]: cookie.value },
      payload: { password: "vault passphrase" },
    });
    expect(relockRes.statusCode).toBe(200);
  });
});

describe("mode: single - logout", () => {
  it("drops the vault, so a copy of the old cookie can't use it", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const loginRes = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "correct-password" } });
    const cookie = loginRes.cookies.find((c: { name: string }) => c.name === "session")!;
    const unlockRes = await app.inject({
      method: "POST",
      url: "/vault/unlock",
      cookies: { [cookie.name]: cookie.value },
      payload: { password: "passphrase" },
    });
    const oldCookie = unlockRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;

    await app.inject({ method: "POST", url: "/auth/logout", cookies: { [oldCookie.name]: oldCookie.value } });

    // secure-session cookies are stateless, but the session id is revoked: a copy of the old cookie is logged out too.
    const statusRes = await app.inject({ method: "GET", url: "/vault/status", cookies: { [oldCookie.name]: oldCookie.value } });
    expect(statusRes.statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/whoami", cookies: { [oldCookie.name]: oldCookie.value } })).statusCode).toBe(401);
    // Logging in again works as usual.
    const again = (await app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "correct-password" } })).cookies.find(
      (c: { name: string }) => c.name === "session",
    )!;
    expect((await app.inject({ method: "GET", url: "/whoami", cookies: { [again.name]: again.value } })).statusCode).toBe(200);
  });
});

describe("mode: single - guessing and weak secrets", () => {
  const login = (app: ReturnType<typeof buildTestApp>["app"], email: string, password: string) =>
    app.inject({ method: "POST", url: "/auth/login", payload: { email, password } });

  it("refuses a short password for the first account, and a short passphrase for a new vault", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    expect((await login(app, "me@example.com", "pw")).statusCode).toBe(400);
    const cookie = (await login(app, "me@example.com", "correct-password")).cookies.find((c: { name: string }) => c.name === "session")!;
    // Follow the cookie jar like a browser: unlock rotates the session id (and
    // kills the copied pre-unlock one), so each reply's cookie replaces the last.
    let current = cookie.value;
    const unlock = async (password: string) => {
      const res = await app.inject({ method: "POST", url: "/vault/unlock", cookies: { [cookie.name]: current }, payload: { password } });
      const next = res.cookies.find((c: { name: string }) => c.name === cookie.name);
      if (next) current = next.value;
      return res;
    };
    expect((await unlock("pass")).statusCode).toBe(400);
    expect((await unlock("passphrase")).statusCode).toBe(200);
  });

  it("blocks an account after too many wrong passwords, and the right one stays blocked until it clears", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    await login(app, "me@example.com", "correct-password");
    for (let i = 0; i < 10; i++) expect((await login(app, "me@example.com", "wrong-guess")).statusCode).toBe(401);
    const blocked = await login(app, "me@example.com", "correct-password");
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("blocks vault unlocks after too many wrong passphrases", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const cookie = (await login(app, "me@example.com", "correct-password")).cookies.find((c: { name: string }) => c.name === "session")!;
    // Follow the cookie jar like a browser: unlock rotates the session id (and
    // kills the copied pre-unlock one), so each reply's cookie replaces the last.
    let current = cookie.value;
    const unlock = async (password: string) => {
      const res = await app.inject({ method: "POST", url: "/vault/unlock", cookies: { [cookie.name]: current }, payload: { password } });
      const next = res.cookies.find((c: { name: string }) => c.name === cookie.name);
      if (next) current = next.value;
      return res;
    };
    expect((await unlock("passphrase")).statusCode).toBe(200);
    for (let i = 0; i < 10; i++) expect((await unlock("wrong-guess")).statusCode).toBe(401);
    expect((await unlock("passphrase")).statusCode).toBe(429);
  });

  it("answers bad input with a 400, not a 500", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const res = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "not-an-email", password: "correct-password" } });
    expect(res.statusCode).toBe(400);
  });

  it("blocks guessing from one address without locking the owner out elsewhere", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const from = (remoteAddress: string, password: string) =>
      app.inject({ method: "POST", url: "/auth/login", remoteAddress, payload: { email: "me@example.com", password } });
    expect((await from("10.0.0.1", "correct-password")).statusCode).toBe(200);
    for (let i = 0; i < 10; i++) expect((await from("10.0.0.66", "wrong-guess")).statusCode).toBe(401);
    expect((await from("10.0.0.66", "correct-password")).statusCode).toBe(429);
    expect((await from("10.0.0.1", "correct-password")).statusCode).toBe(200);
  });

  it("blocks an account guessed at from many addresses, everywhere, and a success elsewhere doesn't reset it", async () => {
    const { app } = buildTestApp("single", { loginLimits: { perAccount: 5 } });
    await app.ready();
    const from = (remoteAddress: string, password: string) =>
      app.inject({ method: "POST", url: "/auth/login", remoteAddress, payload: { email: "me@example.com", password } });
    expect((await from("10.0.0.1", "correct-password")).statusCode).toBe(200);
    for (let i = 0; i < 4; i++) expect((await from(`10.0.1.${i}`, "wrong-guess")).statusCode).toBe(401);
    expect((await from("10.0.0.1", "correct-password")).statusCode).toBe(200);
    expect((await from("10.0.2.1", "wrong-guess")).statusCode).toBe(401);
    expect((await from("10.0.0.1", "correct-password")).statusCode).toBe(429);
  });

  it("checks a password even for unknown accounts, so timing doesn't tell them apart", async () => {
    const { app } = buildTestApp("single", { signup: "closed" });
    await app.ready();
    const login = (email: string) => app.inject({ method: "POST", url: "/auth/login", payload: { email, password: "wrong-guess" } });
    await app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "correct-password" } });
    await login("nobody@example.com"); // warms the dummy hash
    const time = async (email: string) => {
      const start = performance.now();
      expect((await login(email)).statusCode).toBe(401);
      return performance.now() - start;
    };
    const known = await time("me@example.com");
    const unknown = await time("nobody@example.com");
    // Both run Argon2 (tens of ms); without the dummy check the unknown one took about 1 ms.
    expect(unknown).toBeGreaterThan(known / 3);
  });

  it("counts attempts before verifying: a parallel burst gets the budget, not concurrency-many extra guesses", async () => {
    const { app } = buildTestApp("single", { signup: "closed" });
    await app.ready();
    await app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "correct-password" } });
    const results = await Promise.all(
      Array.from({ length: 15 }, () => app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "wrong-guess" } })),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([401, 401, 401, 401, 401, 401, 401, 401, 401, 401, 429, 429, 429, 429, 429]);
  });

  it("hides unexpected errors behind a bare 500", async () => {
    const { app } = buildTestApp("single", {
      onLogin: () => {
        throw new Error("SQLITE_CORRUPT: secret detail");
      },
    });
    await app.ready();
    const res = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "correct-password" } });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "internal error" });
  });
});

describe("open signup", () => {
  it("makes an account by name when asked to, never from a login that says not to", async () => {
    const { app, db } = buildTestApp("single", { signup: "open" });
    await app.ready();
    const login = (payload: object) => app.inject({ method: "POST", url: "/auth/login", payload });
    expect((await app.inject({ url: "/auth/status" })).json()).toMatchObject({ signup: "open" });
    const ana = { email: "ana@example.com", password: "correct-password" };
    expect((await login({ ...ana, create: false })).statusCode).toBe(401);
    expect(db.select().from(schema.user).all()).toEqual([]);
    expect((await login({ ...ana, create: true, name: " Ana " })).statusCode).toBe(200);
    expect(db.select().from(schema.user).all()).toMatchObject([{ email: "ana@example.com", displayName: "Ana" }]);
    expect((await login({ ...ana, create: false })).statusCode).toBe(200);
    // Someone who has an account isn't renamed, nor let in without the password.
    expect((await login({ ...ana, password: "another-password", create: true, name: "Eve" })).statusCode).toBe(401);
    expect((await login({ email: "bob@example.com", password: "correct-password", create: true })).statusCode).toBe(200);
    expect(db.select().from(schema.user).all()).toMatchObject([{ displayName: "Ana" }, { displayName: "bob" }]);
  });

  it("isn't offered when it's closed, and can't be asked for", async () => {
    const { app } = buildTestApp("single", { signup: "closed" });
    await app.ready();
    await app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "correct-password" } });
    expect((await app.inject({ url: "/auth/status" })).json()).not.toHaveProperty("signup");
    const res = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "ana@example.com", password: "correct-password", create: true } });
    expect(res.statusCode).toBe(401);
  });
});

describe("bootstrapEmail - only the owner creates the first account", () => {
  it("single mode: other emails can't create it, the owner's can (any case)", async () => {
    const { app } = buildTestApp("single", { signup: "closed", bootstrapEmail: "Owner@Example.com" });
    await app.ready();
    const login = (email: string) => app.inject({ method: "POST", url: "/auth/login", payload: { email, password: "correct-password" } });
    expect((await login("stranger@example.com")).statusCode).toBe(401);
    expect((await login("owner@example.com")).statusCode).toBe(200);
    expect((await login("stranger@example.com")).statusCode).toBe(401);
  });

  it("oidc: needs the owner's email, verified by the IdP", async () => {
    const { app } = buildTestApp("oidc", { signup: "closed", bootstrapEmail: "owner@example.com" });
    await app.ready();
    const callback = async (subject: string, email: string, emailVerified: boolean) => {
      vi.mocked(handleOidcCallback).mockResolvedValueOnce({ issuer: "https://idp.example.com", subject, email, emailVerified, isAuthorized: true });
      const cookie = (await app.inject({ method: "GET", url: "/auth/oidc/login" })).cookies.find((c: { name: string }) => c.name === "session")!;
      return app.inject({ method: "GET", url: "/auth/oidc/callback?code=c&state=test-state", cookies: { [cookie.name]: cookie.value } });
    };
    expect((await callback("s1", "stranger@example.com", true)).statusCode).toBe(403);
    expect((await callback("s2", "owner@example.com", false)).statusCode).toBe(403);
    expect((await callback("s3", "owner@example.com", true)).statusCode).toBe(302);
  });

  it("oidc: a failed code exchange is a 400 to retry, not a 500", async () => {
    const { app } = buildTestApp("oidc");
    await app.ready();
    vi.mocked(handleOidcCallback).mockRejectedValueOnce(new Error("state mismatch: internal detail"));
    const cookie = (await app.inject({ method: "GET", url: "/auth/oidc/login" })).cookies.find((c: { name: string }) => c.name === "session")!;
    const res = await app.inject({ method: "GET", url: "/auth/oidc/callback?code=c&state=test-state", cookies: { [cookie.name]: cookie.value } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).not.toContain("internal detail");
  });

  it("oidc: a browser goes back to the app with an error code, not a JSON page", async () => {
    const { app } = buildTestApp("oidc", { signup: "closed", bootstrapEmail: "owner@example.com" });
    await app.ready();
    const browserCallback = async () => {
      const cookie = (await app.inject({ method: "GET", url: "/auth/oidc/login" })).cookies.find((c: { name: string }) => c.name === "session")!;
      return app.inject({
        method: "GET",
        url: "/auth/oidc/callback?code=c&state=test-state",
        cookies: { [cookie.name]: cookie.value },
        headers: { accept: "text/html,application/xhtml+xml" },
      });
    };
    vi.mocked(handleOidcCallback).mockResolvedValueOnce({
      issuer: "https://idp.example.com",
      subject: "x",
      email: "stranger@example.com",
      emailVerified: true,
      isAuthorized: true,
    });
    let res = await browserCallback();
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("http://localhost:5173/?login_error=signup-closed");
    vi.mocked(handleOidcCallback).mockRejectedValueOnce(new Error("bad state"));
    res = await browserCallback();
    expect(res.headers.location).toBe("http://localhost:5173/?login_error=failed");
    vi.mocked(handleOidcCallback).mockResolvedValueOnce({
      issuer: "https://idp.example.com",
      subject: "y",
      email: "a@example.com",
      emailVerified: true,
      isAuthorized: false,
    });
    res = await browserCallback();
    expect(res.headers.location).toBe("http://localhost:5173/?login_error=not-authorized");
  });
});

describe("mode: single - caller without the vault", () => {
  it("identifies a logged-in caller before unlock; unlocking rotates the session id", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    expect((await app.inject({ method: "GET", url: "/whoami" })).statusCode).toBe(401);

    const loginRes = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "correct-password" } });
    let cookie = loginRes.cookies.find((c: { name: string }) => c.name === "session")!;
    const whoRes = await app.inject({ method: "GET", url: "/whoami", cookies: { [cookie.name]: cookie.value } });
    expect(whoRes.statusCode).toBe(200);
    const who = whoRes.json() as { userId: number; sessionId: string };
    expect(who.userId).toBeGreaterThan(0);
    expect((await app.inject({ method: "GET", url: "/secret", cookies: { [cookie.name]: cookie.value } })).statusCode).toBe(423);

    const unlockRes = await app.inject({
      method: "POST",
      url: "/vault/unlock",
      cookies: { [cookie.name]: cookie.value },
      payload: { password: "passphrase" },
    });
    cookie = unlockRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;
    const secretRes = await app.inject({ method: "GET", url: "/secret", cookies: { [cookie.name]: cookie.value } });
    // /secret answers the vault gate's ids; /whoami additionally carries the login's auth facts.
    // Unlock rotated the id: same user, new session id (a cookie copied while locked stays locked-out).
    const secret = secretRes.json() as { userId: number; sessionId: string };
    expect(secret.userId).toBe(who.userId);
    expect(secret.sessionId).not.toBe(who.sessionId);
  });

  it("starts a new session id on login, so an unlocked vault doesn't carry over", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const loginRes = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "a@example.com", password: "correct-password" } });
    let cookie = loginRes.cookies.find((c: { name: string }) => c.name === "session")!;
    const unlockRes = await app.inject({
      method: "POST",
      url: "/vault/unlock",
      cookies: { [cookie.name]: cookie.value },
      payload: { password: "passphrase" },
    });
    cookie = unlockRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;

    // Another account logs in from the same browser without logging out first.
    const secondRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      cookies: { [cookie.name]: cookie.value },
      payload: { email: "b@example.com", password: "correct-password" },
    });
    cookie = secondRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;
    expect((await app.inject({ method: "GET", url: "/secret", cookies: { [cookie.name]: cookie.value } })).statusCode).toBe(423);
  });
});

describe("mode: single - closed signup, onLogin, accounts", () => {
  const login = (app: ReturnType<typeof Fastify>, email: string, password = "correct-password", cookie?: { name: string; value: string }) =>
    app.inject({ method: "POST", url: "/auth/login", payload: { email, password }, cookies: cookie ? { [cookie.name]: cookie.value } : {} });

  it("lets only the first account sign up, then only accounts the app created", async () => {
    const events: unknown[] = [];
    const { app, db } = buildTestApp("single", { signup: "closed", onLogin: (e) => void events.push(e) });
    await app.ready();

    expect((await login(app, "owner@example.com")).statusCode).toBe(200);
    expect((await login(app, "stranger@example.com")).json()).toEqual({ error: "wrong email or password" });

    const accounts = createAccountStore(db);
    const created = await accounts.create({ email: "new@example.com", password: "temporary1", displayName: "New" });
    expect(created).toEqual({ id: 2 });
    expect(await accounts.create({ email: "new@example.com", password: "x", displayName: "x" })).toEqual({ error: "email-taken" });
    expect((await accounts.list()).map((a) => a.email)).toEqual(["owner@example.com", "new@example.com"]);
    expect((await login(app, "new@example.com", "temporary1")).statusCode).toBe(200);

    expect(events).toEqual([
      { userId: 1, created: true, provider: "local" },
      { userId: 2, created: false, provider: "local" },
    ]);
  });

  it("changes the login password, checking the current one", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const cookie = (await login(app, "me@example.com", "first-password")).cookies.find((c: { name: string }) => c.name === "session")!;
    const change = (currentPassword: string) =>
      app.inject({
        method: "POST",
        url: "/auth/password",
        cookies: { [cookie.name]: cookie.value },
        payload: { currentPassword, newPassword: "second-password" },
      });
    expect((await change("wrong")).statusCode).toBe(401);
    expect((await change("first-password")).statusCode).toBe(200);
    expect((await login(app, "me@example.com", "first-password")).statusCode).toBe(401);
    expect((await login(app, "me@example.com", "second-password")).statusCode).toBe(200);
  });
});

describe("mode: single - account status and self-service rules", () => {
  const cookieOf = (res: { cookies: { name: string; value: string }[] }, prev?: { name: string; value: string }) =>
    res.cookies.find((c: { name: string }) => c.name === "session") ?? prev!;
  async function loggedIn(app: ReturnType<typeof Fastify>, email: string, password = "correct-password") {
    let cookie = cookieOf(await app.inject({ method: "POST", url: "/auth/login", payload: { email, password } }));
    cookie = cookieOf(
      await app.inject({ method: "POST", url: "/vault/unlock", cookies: { [cookie.name]: cookie.value }, payload: { password: "passphrase" } }),
      cookie,
    );
    return cookie;
  }
  const get = (app: ReturnType<typeof Fastify>, url: string, cookie: { name: string; value: string }) =>
    app.inject({ method: "GET", url, cookies: { [cookie.name]: cookie.value } });

  it("disables an account: its sessions end, it can't log in, and enabling restores it", async () => {
    const { app, db, sessionCache } = buildTestApp("single");
    await app.ready();
    await loggedIn(app, "owner@example.com");
    const cookie = await loggedIn(app, "member@example.com");
    const accounts = createAccountStore(db, { sessionCache });
    const memberId = (await accounts.list()).find((a) => a.email === "member@example.com")!.id;

    await accounts.disable(memberId);
    expect((await accounts.list()).find((a) => a.id === memberId)!.disabled).toBe(true);
    expect(sessionCache.unlockedSessions().some((s) => s.userId === memberId)).toBe(false);
    const ended = await get(app, "/vault/status", cookie);
    expect(ended.statusCode).toBe(401);
    expect(ended.json()).toEqual({ error: "session ended" });
    expect((await get(app, "/auth/status", cookie)).json()).toMatchObject({ authenticated: false });
    const refused = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "member@example.com", password: "correct-password" } });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: "account disabled" });
    // A wrong password still gets the generic answer, so disabled accounts don't stand out.
    expect((await app.inject({ method: "POST", url: "/auth/login", payload: { email: "member@example.com", password: "x" } })).statusCode).toBe(401);

    await accounts.enable(memberId);
    expect((await app.inject({ method: "POST", url: "/auth/login", payload: { email: "member@example.com", password: "correct-password" } })).statusCode).toBe(
      200,
    );
  });

  it("logs someone out everywhere, and resets their login password", async () => {
    const { app, db, sessionCache } = buildTestApp("single");
    await app.ready();
    const old = await loggedIn(app, "me@example.com");
    const accounts = createAccountStore(db, { sessionCache });

    await new Promise((r) => setTimeout(r, 5)); // a login in the same millisecond as the cutoff would still count
    await accounts.revokeSessions(1);
    expect((await get(app, "/vault/status", old)).statusCode).toBe(401);
    const fresh = await loggedIn(app, "me@example.com");
    expect((await get(app, "/vault/status", fresh)).statusCode).toBe(200);

    await new Promise((r) => setTimeout(r, 5));
    expect(await accounts.resetPassword(1, "temporary-pass")).toEqual({ ok: true });
    // A reset password ends the sessions from before it.
    expect((await get(app, "/vault/status", fresh)).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "correct-password" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "temporary-pass" } })).statusCode).toBe(200);
    expect(await accounts.resetPassword(999, "x")).toEqual({ error: "no-local-login" });
  });

  it("lets the app's authorizer refuse self-service actions, and nothing else", async () => {
    const seen: string[] = [];
    const authorize = (_caller: unknown, action: string) => (seen.push(action), action !== "vault:setRecoveryKey" && action !== "auth:changePassword");
    const { app } = buildTestApp("single", { authorize }, { authorize });
    await app.ready();
    const cookie = await loggedIn(app, "me@example.com");
    const send = (method: "POST" | "PUT", url: string, payload: object) => app.inject({ method, url, cookies: { [cookie.name]: cookie.value }, payload });

    const recovery = await send("POST", "/vault/methods/recovery", { recoveryKey: "Ab3x-K9fZ-Qp7w-Tz1m-Lk5j-Nc8h-Rv2d-Xg4y" });
    expect(recovery.statusCode).toBe(403);
    expect(recovery.json()).toEqual({ error: "not allowed: vault:setRecoveryKey" });
    expect((await send("POST", "/auth/password", { currentPassword: "correct-password", newPassword: "longenough" })).statusCode).toBe(403);
    expect((await send("PUT", "/vault/methods/password", { newPassword: "another-pass" })).statusCode).toBe(200);
    expect(seen).toEqual(["vault:setRecoveryKey", "auth:changePassword", "vault:changePassphrase"]);
  });
});

describe("mode: single - passkey ownership", () => {
  let app: ReturnType<typeof Fastify>;

  beforeEach(async () => {
    ({ app } = buildTestApp("single"));
    await app.ready();
  });

  /** Logs in, unlocks, registers one passkey; returns the logged-in cookie. */
  async function userWithPasskey(email: string, credentialId: string) {
    const loginRes = await app.inject({ method: "POST", url: "/auth/login", payload: { email, password: "correct-password" } });
    let cookie = loginRes.cookies.find((c: { name: string }) => c.name === "session")!;
    const unlockRes = await app.inject({
      method: "POST",
      url: "/vault/unlock",
      cookies: { [cookie.name]: cookie.value },
      payload: { password: "passphrase" },
    });
    cookie = unlockRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;

    vi.mocked(createPasskeyRegistrationChallenge).mockResolvedValueOnce({
      options: { challenge: "reg" } as never,
      challenge: "reg",
      prfSalt: "cHJmLXNhbHQ",
    });
    const optionsRes = await app.inject({
      method: "POST",
      url: "/vault/methods/passkey/register-options",
      cookies: { [cookie.name]: cookie.value },
    });
    cookie = optionsRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;

    vi.mocked(verifyPasskeyRegistration).mockResolvedValueOnce({
      credentialId,
      publicKey: Buffer.from(`pk-${credentialId}`),
      counter: 0,
    });
    const registerRes = await app.inject({
      method: "POST",
      url: "/vault/methods/passkey",
      cookies: { [cookie.name]: cookie.value },
      payload: { response: {}, prfOutput: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8", label: "device" },
    });
    expect(registerRes.statusCode).toBe(200);
    return registerRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;
  }

  it("rejects another user's passkey", async () => {
    let cookie = await userWithPasskey("a@example.com", "cred-a");
    await userWithPasskey("b@example.com", "cred-b");

    const lockRes = await app.inject({ method: "POST", url: "/vault/lock", cookies: { [cookie.name]: cookie.value } });
    cookie = lockRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;

    vi.mocked(createPasskeyAuthenticationChallenge).mockResolvedValueOnce({
      options: { challenge: "auth" } as never,
      challenge: "auth",
      prfSaltByCredentialId: { "cred-a": "cHJmLXNhbHQ" },
    });
    const optionsRes = await app.inject({
      method: "GET",
      url: "/vault/methods/passkey/auth-options",
      cookies: { [cookie.name]: cookie.value },
    });
    cookie = optionsRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;

    vi.mocked(verifyPasskeyAuthentication).mockResolvedValue({ newCounter: 0 });
    const foreignRes = await app.inject({
      method: "POST",
      url: "/vault/methods/passkey/auth-verify",
      cookies: { [cookie.name]: cookie.value },
      payload: { response: { id: "cred-b" }, prfOutput: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8" },
    });
    expect(foreignRes.statusCode).toBe(401);

    const ownRes = await app.inject({
      method: "POST",
      url: "/vault/methods/passkey/auth-verify",
      cookies: { [cookie.name]: cookie.value },
      payload: { response: { id: "cred-a" }, prfOutput: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8" },
    });
    expect(ownRes.statusCode).toBe(200);
  });
});

describe("mode: oidc - closed signup and onLogin", () => {
  it("refuses new identities once an account exists, links existing emails, and hands claims to onLogin", async () => {
    const events: { created: boolean; claims?: Record<string, unknown> }[] = [];
    const { app } = buildTestApp("oidc", { signup: "closed", onLogin: (e) => void events.push(e) });
    await app.ready();
    const callback = async (subject: string, email: string) => {
      vi.mocked(handleOidcCallback).mockResolvedValueOnce({
        issuer: "https://idp.example.com",
        subject,
        email,
        emailVerified: true,
        isAuthorized: true,
        raw: { sub: subject, roles: ["admin"] },
      });
      const cookie = (await app.inject({ method: "GET", url: "/auth/oidc/login" })).cookies.find((c: { name: string }) => c.name === "session")!;
      return app.inject({ method: "GET", url: "/auth/oidc/callback?code=c&state=test-state", cookies: { [cookie.name]: cookie.value } });
    };

    expect((await callback("first", "owner@example.com")).statusCode).toBe(302); // the very first account
    expect((await callback("second", "stranger@example.com")).statusCode).toBe(403);
    expect((await callback("first", "owner@example.com")).statusCode).toBe(302); // known identity: fine
    expect(events.map((e) => e.created)).toEqual([true, false]);
    expect(events[0]!.claims).toEqual({ sub: "first", roles: ["admin"] });
  });
});

describe("mode: oidc - callback resolution", () => {
  let app: ReturnType<typeof Fastify>;

  beforeEach(async () => {
    ({ app } = buildTestApp("oidc"));
    await app.ready();
  });

  /** Starts a login, returning the cookie the callback needs to find the stashed state/nonce/verifier. */
  async function startLogin() {
    const res = await app.inject({ method: "GET", url: "/auth/oidc/login" });
    return res.cookies.find((c: { name: string }) => c.name === "session")!;
  }

  // `isAuthorizedClaims` itself (default vs. a custom predicate, run
  // against the raw id token claims) is a pure function covered by
  // auth/oidc.test.ts - these only prove the route correctly turns
  // `claims.isAuthorized` into a 403 reject vs. a successful 302 login,
  // which is what the config option is actually for from a caller's view.
  it("rejects the callback when the resolved claims aren't authorized", async () => {
    vi.mocked(handleOidcCallback).mockResolvedValueOnce({
      issuer: "https://idp.example.com",
      subject: "sub-1",
      email: "nope@example.com",
      emailVerified: true,
      isAuthorized: false,
    });
    const cookie = await startLogin();

    const callbackRes = await app.inject({
      method: "GET",
      url: "/auth/oidc/callback?code=test-code&state=test-state",
      cookies: { [cookie.name]: cookie.value },
    });

    expect(callbackRes.statusCode).toBe(403);
  });

  it("logs the browser in when the resolved claims are authorized", async () => {
    vi.mocked(handleOidcCallback).mockResolvedValueOnce({
      issuer: "https://idp.example.com",
      subject: "sub-2",
      email: "yep@example.com",
      emailVerified: true,
      isAuthorized: true,
    });
    const cookie = await startLogin();

    const callbackRes = await app.inject({
      method: "GET",
      url: "/auth/oidc/callback?code=test-code&state=test-state",
      cookies: { [cookie.name]: cookie.value },
    });

    expect(callbackRes.statusCode).toBe(302);
  });

  it("exchanges the code for the registered redirect URL, also behind a proxy that strips a path prefix", async () => {
    // Vite serves the API under /api and strips it: the request arrives as /auth/oidc/callback, but the IdP only
    // accepts the redirect_uri it was given, /api included.
    ({ app } = buildTestApp("oidc", {
      oidc: {
        issuerUrl: "https://idp.example.com",
        clientId: "test-client",
        clientSecret: "test-secret",
        redirectUrl: "https://app.example.com/api/auth/oidc/callback",
      },
    }));
    await app.ready();
    vi.mocked(handleOidcCallback).mockResolvedValueOnce({
      issuer: "https://idp.example.com",
      subject: "sub-3",
      email: "proxy@example.com",
      emailVerified: true,
      isAuthorized: true,
    });
    const cookie = await startLogin();

    const callbackRes = await app.inject({
      method: "GET",
      url: "/auth/oidc/callback?code=test-code&state=test-state",
      cookies: { [cookie.name]: cookie.value },
    });

    expect(callbackRes.statusCode).toBe(302);
    const { currentUrl } = vi.mocked(handleOidcCallback).mock.lastCall![2];
    expect(currentUrl.href).toBe("https://app.example.com/api/auth/oidc/callback?code=test-code&state=test-state");
  });
});

describe("passkey and recovery-key unlock methods", () => {
  let app: ReturnType<typeof Fastify>;
  let cookie: { name: string; value: string };

  beforeEach(async () => {
    ({ app } = buildTestApp("none"));
    await app.ready();
    const unlockRes = await app.inject({
      method: "POST",
      url: "/vault/unlock",
      payload: { password: "correct horse battery staple" },
    });
    cookie = unlockRes.cookies.find((c: { name: string }) => c.name === "session")!;
  });

  it("registers a passkey and unlocks a fresh session with it", async () => {
    vi.mocked(createPasskeyRegistrationChallenge).mockResolvedValueOnce({
      options: { challenge: "reg-challenge-1" } as never,
      challenge: "reg-challenge-1",
      prfSalt: "cHJmLXNhbHQtMQ",
    });

    const optionsRes = await app.inject({
      method: "POST",
      url: "/vault/methods/passkey/register-options",
      cookies: { [cookie.name]: cookie.value },
    });
    cookie = optionsRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;

    vi.mocked(verifyPasskeyRegistration).mockResolvedValueOnce({
      credentialId: "cred-1",
      publicKey: Buffer.from("fake-public-key-1"),
      counter: 0,
    });

    const registerRes = await app.inject({
      method: "POST",
      url: "/vault/methods/passkey",
      cookies: { [cookie.name]: cookie.value },
      payload: { response: {}, prfOutput: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8", label: "Test device" },
    });
    expect(registerRes.statusCode).toBe(200);

    vi.mocked(createPasskeyAuthenticationChallenge).mockResolvedValueOnce({
      options: { challenge: "auth-challenge-1" } as never,
      challenge: "auth-challenge-1",
      prfSaltByCredentialId: { "cred-1": "cHJmLXNhbHQtMQ" },
    });
    const optionsRes2 = await app.inject({ method: "GET", url: "/vault/methods/passkey/auth-options" });
    const freshCookie = optionsRes2.cookies.find((c: { name: string }) => c.name === "session")!;

    vi.mocked(verifyPasskeyAuthentication).mockResolvedValueOnce({ newCounter: 1 });
    const verifyRes = await app.inject({
      method: "POST",
      url: "/vault/methods/passkey/auth-verify",
      cookies: { [freshCookie.name]: freshCookie.value },
      payload: { response: { id: "cred-1" }, prfOutput: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8" },
    });

    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json()).toEqual({ status: "unlocked" });
  });

  it("vault passkey challenges are single-use: a replayed assertion gets no second try", async () => {
    vi.mocked(createPasskeyRegistrationChallenge).mockResolvedValueOnce({
      options: { challenge: "reg-challenge-2" } as never,
      challenge: "reg-challenge-2",
      prfSalt: "cHJmLXNhbHQtMQ",
    });
    const regOptions = await app.inject({ method: "POST", url: "/vault/methods/passkey/register-options", cookies: { [cookie.name]: cookie.value } });
    cookie = regOptions.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;
    vi.mocked(verifyPasskeyRegistration).mockResolvedValueOnce({
      credentialId: "cred-replay",
      publicKey: Buffer.from("fake-public-key-2"),
      counter: 0,
    });
    const registered = await app.inject({
      method: "POST",
      url: "/vault/methods/passkey",
      cookies: { [cookie.name]: cookie.value },
      payload: { response: {}, prfOutput: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8", label: "Replay device" },
    });
    expect(registered.statusCode).toBe(200);

    vi.mocked(createPasskeyAuthenticationChallenge).mockResolvedValueOnce({
      options: { challenge: "auth-challenge-2" } as never,
      challenge: "auth-challenge-2",
      prfSaltByCredentialId: { "cred-replay": "cHJmLXNhbHQtMQ" },
    });
    const optionsRes = await app.inject({ method: "GET", url: "/vault/methods/passkey/auth-options" });
    const freshCookie = optionsRes.cookies.find((c: { name: string }) => c.name === "session")!;
    const verify = (counter: number) => {
      vi.mocked(verifyPasskeyAuthentication).mockResolvedValueOnce({ newCounter: counter });
      return app.inject({
        method: "POST",
        url: "/vault/methods/passkey/auth-verify",
        cookies: { [freshCookie.name]: freshCookie.value },
        payload: { response: { id: "cred-replay" }, prfOutput: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8" },
      });
    };
    const first = await verify(1);
    expect(first.statusCode).toBe(200);
    // Same assertion again with the session as the first attempt left it (challenge cleared):
    // a stateless cookie snapshot from before can't be burned server-side, but the
    // sign-counter check rejects that replay in production.
    const latest = first.cookies.find((c: { name: string }) => c.name === "session")!;
    const replay = await app.inject({
      method: "POST",
      url: "/vault/methods/passkey/auth-verify",
      cookies: { [latest.name]: latest.value },
      payload: { response: { id: "cred-replay" }, prfOutput: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8" },
    });
    expect(replay.statusCode).toBe(400);
  });

  it("refuses malformed recovery keys at registration (they would wrap the DEK under a known KEK)", async () => {
    // Node's base64url decoder would silently decode all of these to ~nothing.
    for (const bad of ["a", "!!!!", "short", "AAAAAAAAAAAAAAAAAAAAAA"]) {
      const res = await app.inject({
        method: "POST",
        url: "/vault/methods/recovery",
        cookies: { [cookie.name]: cookie.value },
        payload: { recoveryKey: bad },
      });
      expect(res.statusCode, bad).toBe(400);
    }
  });

  it("registers a recovery key and unlocks a fresh session with it", async () => {
    const RECOVERY_KEY = "Ab3x-K9fZ-Qp7w-Tz1m-Lk5j-Nc8h-Rv2d-Xg4y";

    const registerRes = await app.inject({
      method: "POST",
      url: "/vault/methods/recovery",
      cookies: { [cookie.name]: cookie.value },
      payload: { recoveryKey: RECOVERY_KEY },
    });
    expect(registerRes.statusCode).toBe(200);

    const unlockRes = await app.inject({
      method: "POST",
      url: "/vault/unlock-with-recovery",
      payload: { recoveryKey: RECOVERY_KEY },
    });
    expect(unlockRes.statusCode).toBe(200);

    const wrongRes = await app.inject({
      method: "POST",
      url: "/vault/unlock-with-recovery",
      payload: { recoveryKey: "0000-0000-0000-0000-0000-0000-0000-0000" },
    });
    expect(wrongRes.statusCode).toBe(401);
  });

  it("changes the password, after which only the new one unlocks", async () => {
    const changeRes = await app.inject({
      method: "PUT",
      url: "/vault/methods/password",
      cookies: { [cookie.name]: cookie.value },
      payload: { newPassword: "new passphrase" },
    });
    expect(changeRes.statusCode).toBe(200);

    const oldRes = await app.inject({ method: "POST", url: "/vault/unlock", payload: { password: "correct horse battery staple" } });
    expect(oldRes.statusCode).toBe(401);
    const newRes = await app.inject({ method: "POST", url: "/vault/unlock", payload: { password: "new passphrase" } });
    expect(newRes.statusCode).toBe(200);
  });

  it("won't change the password or remove a method while locked", async () => {
    await app.inject({
      method: "POST",
      url: "/vault/methods/recovery",
      cookies: { [cookie.name]: cookie.value },
      payload: { recoveryKey: "Ab3x-K9fZ-Qp7w-Tz1m-Lk5j-Nc8h-Rv2d-Xg4y" },
    });
    const methodsRes = await app.inject({ method: "GET", url: "/vault/methods", cookies: { [cookie.name]: cookie.value } });
    const recovery = (methodsRes.json() as { methods: { id: number; method: string }[] }).methods.find((m) => m.method === "recovery")!;

    const lockRes = await app.inject({ method: "POST", url: "/vault/lock", cookies: { [cookie.name]: cookie.value } });
    const locked = lockRes.cookies.find((c: { name: string }) => c.name === "session") ?? cookie;

    const changeRes = await app.inject({
      method: "PUT",
      url: "/vault/methods/password",
      cookies: { [locked.name]: locked.value },
      payload: { newPassword: "attacker" },
    });
    expect(changeRes.statusCode).toBe(404);
    const deleteRes = await app.inject({ method: "DELETE", url: `/vault/methods/${recovery.id}`, cookies: { [locked.name]: locked.value } });
    expect(deleteRes.statusCode).toBe(404);

    const unlockRes = await app.inject({
      method: "POST",
      url: "/vault/unlock",
      cookies: { [locked.name]: locked.value },
      payload: { password: "correct horse battery staple" },
    });
    expect(unlockRes.statusCode).toBe(200);
    const unlocked = unlockRes.cookies.find((c: { name: string }) => c.name === "session") ?? locked;
    const deleteUnlockedRes = await app.inject({
      method: "DELETE",
      url: `/vault/methods/${recovery.id}`,
      cookies: { [unlocked.name]: unlocked.value },
    });
    expect(deleteUnlockedRes.statusCode).toBe(200);
  });
});

describe("mode: single - two-step login (MFA)", () => {
  const webauthn = { rpID: "localhost", rpName: "Test App", origin: "http://localhost:5173" };
  const mfa = (required: (userId: number) => boolean) => ({ mfa: { key: randomBytes(32), issuer: "Test App", webauthn, required } });

  /** One browser: keeps the session cookie between requests, like a real one. */
  function browser(app: ReturnType<typeof buildTestApp>["app"]) {
    let cookie: { name: string; value: string } | undefined;
    return async (method: "GET" | "POST", url: string, payload?: unknown, remoteAddress?: string) => {
      const res = await app.inject({
        method,
        url,
        ...(payload === undefined ? {} : { payload: payload as object }),
        ...(cookie ? { cookies: { [cookie.name]: cookie.value } } : {}),
        ...(remoteAddress ? { remoteAddress } : {}),
      });
      const set = res.cookies.find((c: { name: string }) => c.name === "session");
      if (set) cookie = set.value ? { name: set.name, value: set.value } : undefined;
      return res;
    };
  }
  const codeFor = (secret: string, offsetSteps = 0) => totpCode(base32Decode(secret), totpStep(Date.now()) + offsetSteps);

  it("forces setup when required, then asks for the code at every login; each code works once", async () => {
    const events: { created: boolean }[] = [];
    const { app } = buildTestApp("single", { ...mfa(() => true), onLogin: (e) => void events.push(e) });
    await app.ready();
    const b = browser(app);

    expect((await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).json()).toEqual({ status: "mfa_setup_required" });
    expect((await b("GET", "/auth/status")).json()).toEqual({ mode: "single", signup: "open", authenticated: false, mfa: "setup", passwordMinLength: 8 });
    // Half logged in is nobody to the rest of the app.
    expect((await b("GET", "/whoami")).statusCode).toBe(401);
    expect((await b("POST", "/vault/unlock", { password: "passphrase" })).statusCode).toBe(401);
    expect(events).toEqual([]);

    const { secret, uri } = (await b("POST", "/auth/mfa/totp/setup")).json();
    expect(uri).toContain("otpauth://totp/Test%20App%3Ame%40example.com");
    expect((await b("POST", "/auth/mfa/totp/confirm", { code: "000000" })).statusCode).toBe(401);
    const confirmed = await b("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret) });
    expect(confirmed.json().status).toBe("logged_in");
    expect(confirmed.json().recoveryCodes).toHaveLength(10);
    expect((await b("GET", "/whoami")).statusCode).toBe(200);
    expect(events.map((e) => e.created)).toEqual([true]);

    const next = browser(app);
    expect((await next("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).json()).toEqual({
      status: "mfa_required",
      factors: ["totp"],
    });
    expect((await next("GET", "/auth/status")).json().mfa).toBe("verify");
    // The code that confirmed the setup can't be used again.
    expect((await next("POST", "/auth/mfa/verify/totp", { code: codeFor(secret) })).statusCode).toBe(401);
    expect((await next("POST", "/auth/mfa/verify/totp", { code: codeFor(secret, 1) })).json()).toEqual({ status: "logged_in" });
    expect((await next("GET", "/whoami")).statusCode).toBe(200);
    expect(events.map((e) => e.created)).toEqual([true, false]);
  });

  it("requiredWhen: a second factor is demanded from unseen devices, with the login's risk context", async () => {
    const contexts: { userId: number; seenBefore: boolean; knownDevice: boolean; previousLoginAt: string | null; created: boolean }[] = [];
    const { app } = buildTestApp("single", {
      mfa: {
        key: randomBytes(32),
        issuer: "Test App",
        webauthn,
        requiredWhen: (ctx) => {
          contexts.push(ctx);
          return ctx.previousLoginAt !== null && !ctx.seenBefore;
        },
      },
    });
    await app.ready();
    const login = (ua: string, cookies?: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: "/auth/login",
        headers: { "user-agent": ua },
        ...(cookies ? { cookies } : {}),
        payload: { email: "me@example.com", password: "correct-password" },
      });

    // First login (creates the account): nothing to compare against, no second step.
    const first = await login("browser-a");
    expect(first.json()).toEqual({ status: "logged_in" });
    expect(contexts.at(-1)).toMatchObject({ created: true, seenBefore: false, previousLoginAt: null });
    // Same device again (with the known-device cookie this browser was issued): still straight in.
    const deviceCookie = first.cookies.find((c) => c.name === "known_device")!.value;
    expect((await login("browser-a", { known_device: deviceCookie })).json()).toEqual({ status: "logged_in" });
    expect(contexts.at(-1)).toMatchObject({ created: false, seenBefore: true, knownDevice: true });
    expect(typeof contexts.at(-1)?.previousLoginAt).toBe("string");
    // A never-seen device: the second step is demanded (setup, having no factor yet).
    expect((await login("browser-b")).json()).toEqual({ status: "mfa_setup_required" });
    expect(contexts.at(-1)).toMatchObject({ userId: 1, seenBefore: false, knownDevice: false, userAgent: "browser-b" });
  });

  it("logs in with a recovery code once per code", async () => {
    const { app } = buildTestApp(
      "single",
      mfa(() => true),
    );
    await app.ready();
    const b = browser(app);
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const { secret } = (await b("POST", "/auth/mfa/totp/setup")).json();
    const { recoveryCodes } = (await b("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret) })).json();

    const login = async (code: string) => {
      const c = browser(app);
      await c("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
      return c("POST", "/auth/mfa/verify/recovery", { code });
    };
    const first = await login(recoveryCodes[0].toUpperCase().replace("-", " "));
    expect(first.json()).toEqual({ status: "logged_in", recoveryCodesLeft: 9 });
    expect((await login(recoveryCodes[0])).statusCode).toBe(401);
  });

  it("blocks after too many wrong codes, and a mid-login session expires", async () => {
    const { app } = buildTestApp(
      "single",
      mfa(() => true),
    );
    await app.ready();
    const b = browser(app);
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const { secret } = (await b("POST", "/auth/mfa/totp/setup")).json();
    await b("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret) });

    const c = browser(app);
    await c("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    for (let i = 0; i < 10; i++) expect((await c("POST", "/auth/mfa/verify/totp", { code: "000000" })).statusCode).toBe(401);
    expect((await c("POST", "/auth/mfa/verify/totp", { code: codeFor(secret, 1) })).statusCode).toBe(429);

    const d = browser(app);
    await d("POST", "/auth/login", { email: "me@example.com", password: "correct-password" }, "10.0.0.9");
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60_000);
    try {
      expect((await d("GET", "/auth/status")).json()).toEqual({ mode: "single", signup: "open", authenticated: false, passwordMinLength: 8 });
      expect((await d("POST", "/auth/mfa/verify/recovery", { code: "x" })).statusCode).toBe(401);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("ends an earlier login in the same browser when the next one stops at the second step", async () => {
    const { app, db } = buildTestApp(
      "single",
      mfa((userId) => userId === 2),
    );
    await app.ready();
    const b = browser(app);
    await b("POST", "/auth/login", { email: "first@example.com", password: "correct-password" });
    await createAccountStore(db).create({ email: "second@example.com", password: "password2", displayName: "Second" });
    expect((await b("GET", "/whoami")).json().userId).toBe(1);
    expect((await b("POST", "/auth/login", { email: "second@example.com", password: "password2" })).json().status).toBe("mfa_setup_required");
    expect((await b("GET", "/whoami")).statusCode).toBe(401);
  });

  it("not required: logs straight in until someone sets a factor up, which then needs their password", async () => {
    const { app, db } = buildTestApp(
      "single",
      mfa(() => false),
    );
    await app.ready();
    const b = browser(app);
    expect((await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).json()).toEqual({ status: "logged_in" });

    const { secret } = (await b("POST", "/auth/mfa/totp/setup")).json();
    expect((await b("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret) })).statusCode).toBe(401); // no password
    expect((await b("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret), password: "wrong-pass" })).statusCode).toBe(401);
    const added = await b("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret), password: "correct-password" });
    expect(added.json().status).toBe("added");
    expect(added.json().recoveryCodes).toHaveLength(10);
    expect((await createAccountStore(db).list())[0]!.mfa).toBe(true);

    const status = (await b("GET", "/auth/mfa")).json();
    expect(status.stage).toBe("full");
    const totp = status.factors.find((f: { kind: string }) => f.kind === "totp");
    expect((await b("POST", "/auth/mfa/remove", { id: totp.id, password: "correct-password" })).json()).toEqual({ status: "removed" });
    // The recovery codes went with the last authenticator.
    expect((await b("GET", "/auth/mfa")).json().factors).toEqual([]);
    expect((await browser(app)("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).json()).toEqual({ status: "logged_in" });
  });

  it("required: the last factor can't be removed; an admin reset clears them and ends sessions", async () => {
    const { app, db } = buildTestApp(
      "single",
      mfa(() => true),
    );
    await app.ready();
    const b = browser(app);
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const { secret } = (await b("POST", "/auth/mfa/totp/setup")).json();
    await b("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret) });
    const totp = (await b("GET", "/auth/mfa")).json().factors.find((f: { kind: string }) => f.kind === "totp");
    expect((await b("POST", "/auth/mfa/remove", { id: totp.id, password: "correct-password" })).statusCode).toBe(409);

    await createAccountStore(db).resetMfa(1);
    expect((await b("GET", "/whoami")).statusCode).toBe(401);
    expect((await browser(app)("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).json()).toEqual({
      status: "mfa_setup_required",
    });
  });

  it("sets up a login passkey mid-login and logs in with it", async () => {
    const { app } = buildTestApp(
      "single",
      mfa(() => true),
    );
    await app.ready();
    const b = browser(app);
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    expect((await b("POST", "/auth/mfa/passkey/options")).json().options.challenge).toBeTruthy();
    vi.mocked(verifyPasskeyRegistration).mockResolvedValueOnce({ credentialId: "cred-1", publicKey: Buffer.from("pk"), counter: 0 });
    const registered = await b("POST", "/auth/mfa/passkey", { response: { id: "cred-1" }, label: "YubiKey" });
    expect(registered.json().status).toBe("logged_in");

    const c = browser(app);
    expect((await c("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).json()).toEqual({
      status: "mfa_required",
      factors: ["passkey"],
    });
    expect((await c("POST", "/auth/mfa/verify/passkey/options")).json().options.allowCredentials).toEqual([{ id: "cred-1", type: "public-key" }]);
    vi.mocked(verifyPasskeyAuthentication).mockResolvedValueOnce({ newCounter: 0 });
    expect((await c("POST", "/auth/mfa/verify/passkey", { response: { id: "cred-1" } })).json()).toEqual({ status: "logged_in" });
    expect((await c("GET", "/whoami")).statusCode).toBe(200);
  });

  it("refuses a disabled account mid-login, and erasure removes its factors", async () => {
    const { app, db } = buildTestApp(
      "single",
      mfa(() => true),
    );
    await app.ready();
    const b = browser(app);
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const { secret } = (await b("POST", "/auth/mfa/totp/setup")).json();
    await b("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret) });

    const c = browser(app);
    await c("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const accounts = createAccountStore(db);
    await accounts.disable(1);
    expect((await c("POST", "/auth/mfa/verify/totp", { code: codeFor(secret, 1) })).statusCode).toBe(401);
    await accounts.erase(1);
    expect(db.select().from(schema.userMfaFactor).all()).toEqual([]);
  });
});

describe("invites and OIDC hardening", () => {
  function browser(app: ReturnType<typeof buildTestApp>["app"]) {
    let cookie: { name: string; value: string } | undefined;
    return async (method: "GET" | "POST", url: string, payload?: unknown, remoteAddress?: string) => {
      const res = await app.inject({
        method,
        url,
        ...(payload === undefined ? {} : { payload: payload as object }),
        ...(cookie ? { cookies: { [cookie.name]: cookie.value } } : {}),
        ...(remoteAddress ? { remoteAddress } : {}),
      });
      const set = res.cookies.find((c: { name: string }) => c.name === "session");
      if (set) cookie = set.value ? { name: set.name, value: set.value } : undefined;
      return res;
    };
  }
  const idpLogin = (
    subject: string,
    email: string,
    extra: Partial<Parameters<typeof vi.mocked<typeof handleOidcCallback>>[0]> & {
      isAuthorized?: boolean;
      emailVerified?: boolean;
      raw?: Record<string, unknown>;
    } = {},
  ) =>
    vi
      .mocked(handleOidcCallback)
      .mockResolvedValueOnce({ issuer: "https://idp.example.com", subject, email, emailVerified: true, isAuthorized: true, raw: { sub: subject }, ...extra });
  const callback = "/auth/oidc/callback?code=c&state=test-state";

  it("single mode: the link shows who it's for, sets the password once, then works like a normal login", async () => {
    const { app, db } = buildTestApp("single", { signup: "closed" });
    await app.ready();
    await browser(app)("POST", "/auth/login", { email: "owner@example.com", password: "correct-password" });
    const accounts = createAccountStore(db);
    const invited = await accounts.invite({ email: "jana@example.com", displayName: "Jana" });
    if (!("token" in invited)) throw new Error("no invite");
    // Invited but no password yet: logging in does nothing.
    expect((await browser(app)("POST", "/auth/login", { email: "jana@example.com", password: "correct-password" })).statusCode).toBe(401);

    const b = browser(app);
    expect((await b("GET", `/auth/invites/${invited.token}`)).json()).toMatchObject({ mode: "single", email: "jana@example.com", displayName: "Jana" });
    expect((await b("POST", `/auth/invites/${invited.token}/accept`, { password: "short" })).statusCode).toBe(400);
    expect((await b("POST", `/auth/invites/${invited.token}/accept`, { password: "janas-password" })).json()).toEqual({ status: "logged_in" });
    expect((await b("GET", "/whoami")).json().userId).toBe(invited.id);
    expect((await browser(app)("GET", `/auth/invites/${invited.token}`)).statusCode).toBe(404);
    expect((await browser(app)("POST", "/auth/login", { email: "jana@example.com", password: "janas-password" })).json()).toEqual({ status: "logged_in" });
    // Accepting sets a password like any rotation: remembered devices are forgotten.
    expect(db.select({ epoch: schema.user.devicesEpoch }).from(schema.user).where(eq(schema.user.id, invited.id)).get()?.epoch).toBeGreaterThan(0);
    expect((await accounts.list()).find((a) => a.id === invited.id)).toMatchObject({ login: true, invite: { state: "accepted" } });
    expect(await accounts.reinvite(invited.id)).toEqual({ error: "accepted" });
  });

  it("single mode with required MFA: accepting goes on to setting up a factor", async () => {
    const { app, db } = buildTestApp("single", {
      mfa: { key: randomBytes(32), issuer: "T", webauthn: { rpID: "localhost", rpName: "T", origin: "http://localhost:5173" }, required: () => true },
    });
    await app.ready();
    const invited = await createAccountStore(db).invite({ email: "jana@example.com", displayName: "Jana" });
    if (!("token" in invited)) throw new Error("no invite");
    const b = browser(app);
    expect((await b("POST", `/auth/invites/${invited.token}/accept`, { password: "janas-password" })).json()).toEqual({ status: "mfa_setup_required" });
    expect((await b("GET", "/whoami")).statusCode).toBe(401);
  });

  it("a new invite replaces the old link; revoked, expired and disabled ones don't work", async () => {
    const { app, db } = buildTestApp("single");
    await app.ready();
    const accounts = createAccountStore(db);
    const first = await accounts.invite({ email: "jana@example.com", displayName: "Jana" });
    if (!("token" in first)) throw new Error("no invite");
    const second = await accounts.reinvite(first.id);
    if (!("token" in second)) throw new Error("no reinvite");
    expect((await browser(app)("GET", `/auth/invites/${first.token}`)).statusCode).toBe(404);
    expect((await browser(app)("GET", `/auth/invites/${second.token}`)).statusCode).toBe(200);

    await accounts.revokeInvite(first.id);
    expect((await browser(app)("GET", `/auth/invites/${second.token}`)).statusCode).toBe(404);
    expect((await accounts.list())[0]!.invite?.state).toBe("revoked");

    const third = await accounts.reinvite(first.id);
    if (!("token" in third)) throw new Error("no reinvite");
    await accounts.disable(first.id);
    // Disabling burns open links outright (they don't revive on re-enable).
    expect((await browser(app)("POST", `/auth/invites/${third.token}/accept`, { password: "janas-password" })).statusCode).toBe(404);
    await accounts.enable(first.id);

    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 8 * 86_400_000);
    try {
      expect((await browser(app)("GET", `/auth/invites/${third.token}`)).statusCode).toBe(404);
      expect((await accounts.list())[0]!.invite?.state).toBe("revoked");
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("limits guessing at invite links per address", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    for (let i = 0; i < 20; i++) expect((await browser(app)("GET", `/auth/invites/nope-${i}`, undefined, "10.1.1.1")).statusCode).toBe(404);
    expect((await browser(app)("GET", "/auth/invites/nope", undefined, "10.1.1.1")).statusCode).toBe(429);
    expect((await browser(app)("GET", "/auth/invites/nope", undefined, "10.1.1.2")).statusCode).toBe(404);
  });

  it("oidc: an invite ties whatever login the person uses to the invited account, once", async () => {
    const { app, db } = buildTestApp("oidc", { signup: "closed", linkByEmail: false });
    await app.ready();
    const accounts = createAccountStore(db);
    const owner = browser(app);
    await owner("GET", "/auth/oidc/login");
    idpLogin("owner-sub", "owner@example.com");
    expect((await owner("GET", callback)).statusCode).toBe(302);

    const invited = await accounts.invite({ email: "jana@example.com", displayName: "Jana" });
    if (!("token" in invited)) throw new Error("no invite");
    const b = browser(app);
    const start = await b("GET", `/auth/invites/${invited.token}/start`);
    expect(start.statusCode).toBe(302);
    expect(start.headers.location).toContain("idp.example.com");
    // A different (even unverified) address at the IdP is fine: the invite is the proof.
    idpLogin("jana-sub", "jana.private@example.org", { emailVerified: false });
    expect((await b("GET", callback)).statusCode).toBe(302);
    expect((await b("GET", "/whoami")).json().userId).toBe(invited.id);

    const again = browser(app);
    expect((await again("GET", `/auth/invites/${invited.token}/start`)).statusCode).toBe(404);
    await again("GET", "/auth/oidc/login");
    idpLogin("jana-sub", "jana.private@example.org");
    expect((await again("GET", callback)).statusCode).toBe(302);
    expect((await again("GET", "/whoami")).json().userId).toBe(invited.id);
  });

  it("oidc: an invite can't be taken by a login that already belongs to someone", async () => {
    const { app, db } = buildTestApp("oidc", { signup: "closed" });
    await app.ready();
    const owner = browser(app);
    await owner("GET", "/auth/oidc/login");
    idpLogin("owner-sub", "owner@example.com");
    await owner("GET", callback);
    const invited = await createAccountStore(db).invite({ email: "jana@example.com", displayName: "Jana" });
    if (!("token" in invited)) throw new Error("no invite");
    const b = browser(app);
    await b("GET", `/auth/invites/${invited.token}/start`);
    idpLogin("owner-sub", "owner@example.com");
    expect((await b("GET", callback)).statusCode).toBe(403);
    expect((await browser(app)("GET", `/auth/invites/${invited.token}`)).statusCode).toBe(200);
  });

  it("oidc: taking the role away at the IdP locks a known person out", async () => {
    const { app } = buildTestApp("oidc");
    await app.ready();
    const b = browser(app);
    await b("GET", "/auth/oidc/login");
    idpLogin("sub-1", "me@example.com");
    expect((await b("GET", callback)).statusCode).toBe(302);
    const c = browser(app);
    await c("GET", "/auth/oidc/login");
    idpLogin("sub-1", "me@example.com", { isAuthorized: false });
    expect((await c("GET", callback)).statusCode).toBe(403);
  });

  it("oidc: oidcRequireMfa refuses logins whose amr shows no second factor", async () => {
    const { app } = buildTestApp("oidc", { oidcRequireMfa: true });
    await app.ready();
    const b = browser(app);
    await b("GET", "/auth/oidc/login");
    idpLogin("sub-1", "me@example.com", { raw: { sub: "sub-1", amr: ["pwd"] } });
    expect((await b("GET", callback)).statusCode).toBe(403);
    await b("GET", "/auth/oidc/login");
    idpLogin("sub-1", "me@example.com", { raw: { sub: "sub-1", amr: ["pwd", "mfa"] } });
    expect((await b("GET", callback)).statusCode).toBe(302);
  });

  it("oidc: linking by email can be switched off, kept from some accounts, and never doubles up an IdP login", async () => {
    const { app, db } = buildTestApp("oidc", { linkByEmail: (userId) => userId !== 1 });
    await app.ready();
    await createAccountStore(db).create({ email: "root@example.com", password: "correct-password", displayName: "Root" });
    await createAccountStore(db).create({ email: "jana@example.com", password: "correct-password", displayName: "Jana" });
    // Both proved their email: linking is allowed to them in principle (the function below keeps Root out).
    await db.update(schema.user).set({ emailVerifiedAt: new Date() }).run();
    const login = async (subject: string, email: string) => {
      const b = browser(app);
      await b("GET", "/auth/oidc/login");
      idpLogin(subject, email);
      return (await b("GET", callback)).statusCode;
    };
    expect(await login("evil", "root@example.com")).toBe(403);
    expect(await login("jana-1", "jana@example.com")).toBe(302);
    // Same email, another login at the same IdP: someone else, not a second way into Jana's account.
    expect(await login("jana-2", "jana@example.com")).toBe(403);
  });

  it("oidc: a verified IdP login never links into an account that only typed the address (pre-hijacking)", async () => {
    const { app, db } = buildTestApp("oidc");
    await app.ready();
    // Someone squatted the address with a plain password account; the email was never proved.
    const squatted = await createAccountStore(db).create({ email: "victim@example.com", password: "correct-password", displayName: "Squatter" });
    if (!("id" in squatted)) throw new Error("create failed");
    const b = browser(app);
    await b("GET", "/auth/oidc/login");
    idpLogin("victim-sub", "victim@example.com"); // the IdP verified the claim
    // Refused (use-invite): not linked into the squatted account, and no shadow account either.
    expect((await b("GET", callback)).statusCode).toBe(403);
    expect((await b("GET", "/whoami")).statusCode).toBe(401);
    const identities = await db.select().from(schema.userIdentity).where(eq(schema.userIdentity.userId, squatted.id));
    expect(identities).toHaveLength(1); // still only the squatter's local login
  });

  it("provisioning: an invited person exists at the IdP and their first login matches them directly; erasure removes them there", async () => {
    const calls: string[] = [];
    const provisioner = {
      issuer: "https://idp.example.com",
      createUser: async ({ email }: { email: string }) => (calls.push(`create ${email}`), { subject: "zit-42" }),
      sendInvite: async (subject: string) => void calls.push(`invite ${subject}`),
      removeUser: async (subject: string) => void calls.push(`remove ${subject}`),
      setRoles: async (subject: string, roles: readonly string[]) => void calls.push(`roles ${subject} ${roles.join(",")}`),
    };
    const { app, db } = buildTestApp("oidc", { signup: "closed", linkByEmail: false });
    await app.ready();
    const accounts = createAccountStore(db, { provisioner });
    const invited = await accounts.invite({ email: "jana@example.com", displayName: "Jana", idpInvite: true });
    if (!("token" in invited)) throw new Error("no invite");
    expect(calls).toEqual(["create jana@example.com", "invite zit-42"]);
    expect(await accounts.setIdpRoles(invited.id, ["trainer"])).toEqual({ ok: true });
    expect(calls.at(-1)).toBe("roles zit-42 trainer");
    expect(await accounts.setIdpRoles(9999, ["trainer"])).toEqual({ error: "no-idp" });

    const b = browser(app);
    await b("GET", "/auth/oidc/login");
    idpLogin("zit-42", "jana@example.com");
    expect((await b("GET", callback)).statusCode).toBe(302);
    expect((await b("GET", "/whoami")).json().userId).toBe(invited.id);

    await accounts.disable(invited.id);
    expect(await accounts.erase(invited.id)).toEqual({ ok: true, idp: "removed" });
    expect(calls.at(-1)).toBe("remove zit-42");
  });

  it("provisioning: when the IdP refuses, no account is made here", async () => {
    const provisioner = {
      issuer: "https://idp.example.com",
      createUser: async () => {
        throw new Error("zitadel POST /v2/users/new: 409 User already exists");
      },
      sendInvite: async () => {},
      removeUser: async () => {},
    };
    const { db } = buildTestApp("oidc");
    const accounts = createAccountStore(db, { provisioner });
    expect(await accounts.invite({ email: "jana@example.com", displayName: "Jana" })).toMatchObject({ error: "idp" });
    expect(await accounts.list()).toEqual([]);
  });
});

describe("hardening from the 2026-11 audit", () => {
  type Cookie = { name: string; value: string };
  /** One browser: keeps its cookies (session and known device) between requests. */
  function browser(app: ReturnType<typeof buildTestApp>["app"], remoteAddress = "127.0.0.1") {
    const jar = new Map<string, string>();
    const call = async (method: "GET" | "POST", url: string, payload?: unknown) => {
      const res = await app.inject({
        method,
        url,
        remoteAddress,
        cookies: Object.fromEntries(jar),
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
      for (const c of res.cookies) c.value ? jar.set(c.name, c.value) : jar.delete(c.name);
      return res;
    };
    return Object.assign(call, { jar, cookie: (name = "session"): Cookie => ({ name, value: jar.get(name)! }) });
  }
  const webauthn = { rpID: "localhost", rpName: "Test App", origin: "http://localhost:5173" };
  const codeFor = (secret: string, offsetSteps = 0) => totpCode(base32Decode(secret), totpStep(Date.now()) + offsetSteps);

  it("changing the password: a stolen cookie can't be used to guess the current one at full speed", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const mine = browser(app);
    await mine("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const thief = browser(app);
    thief.jar.set("session", mine.jar.get("session")!);
    for (let i = 0; i < 10; i++)
      expect((await thief("POST", "/auth/password", { currentPassword: `guess-${i}`, newPassword: "newpassword1" })).statusCode).toBe(401);
    expect((await thief("POST", "/auth/password", { currentPassword: "correct-password", newPassword: "newpassword1" })).statusCode).toBe(429);
  });

  it("changing the password ends the other logins and their vaults, keeps this one, and tells the app", async () => {
    const events: unknown[] = [];
    const { app, sessionCache } = buildTestApp("single", { onSecurityEvent: (e) => void events.push(e) });
    await app.ready();
    const mine = browser(app);
    await mine("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    await mine("POST", "/vault/unlock", { password: "passphrase" });
    const copy = mine.jar.get("session")!;
    const other = browser(app);
    await other("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    await other("POST", "/vault/unlock", { password: "passphrase" });
    await new Promise((r) => setTimeout(r, 5));

    expect((await mine("POST", "/auth/password", { currentPassword: "correct-password", newPassword: "newpassword1" })).statusCode).toBe(200);
    expect((await mine("GET", "/secret")).statusCode).toBe(200);
    expect((await other("GET", "/whoami")).statusCode).toBe(401);
    expect(sessionCache.unlockedSessions()).toHaveLength(1);
    // Even a copy of this session's own cookie from before the change is out: only the browser that changed it carries on.
    expect((await app.inject({ method: "GET", url: "/whoami", cookies: { session: copy } })).statusCode).toBe(401);
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual([{ userId: 1, kind: "password-changed" }]);
  });

  it("a disabled account's (or logged-out) cookie can't change the password", async () => {
    const { app, db, sessionCache } = buildTestApp("single");
    await app.ready();
    const b = browser(app);
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const copy = b.jar.get("session")!;
    await createAccountStore(db, { sessionCache }).disable(1);
    const res = await app.inject({
      method: "POST",
      url: "/auth/password",
      cookies: { session: copy },
      payload: { currentPassword: "correct-password", newPassword: "newpassword1" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("a known browser still logs in while the account is locked out by guessing from many addresses", async () => {
    const { app } = buildTestApp("single", { loginLimits: { perAccount: 5 } });
    await app.ready();
    const owner = browser(app, "10.0.0.1");
    expect((await owner("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).statusCode).toBe(200);
    expect(owner.jar.has("known_device")).toBe(true);
    await owner("POST", "/auth/logout");

    for (let i = 0; i < 5; i++)
      await app.inject({ method: "POST", url: "/auth/login", remoteAddress: `10.0.1.${i}`, payload: { email: "me@example.com", password: "wrong-guess" } });
    // Strangers (and a new browser of the owner's) are locked out...
    const stranger = browser(app, "10.0.0.1");
    expect((await stranger("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).statusCode).toBe(429);
    // ...the owner's known browser isn't.
    expect((await owner("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).statusCode).toBe(200);

    // The cookie only counts for its own account, and only as signed.
    await app.inject({ method: "POST", url: "/auth/login", payload: { email: "other@example.com", password: "correct-password" } });
    const device = owner.jar.get("known_device")!;
    const forged = device.replace(/^1\./, "2.");
    for (const value of [device, forged]) {
      const res = await app.inject({
        method: "POST",
        url: "/auth/login",
        remoteAddress: "10.0.9.9",
        cookies: { known_device: value },
        payload: { email: "other@example.com", password: "correct-password" },
      });
      expect(res.statusCode).toBe(200);
    }
    const tampered = await app.inject({
      method: "POST",
      url: "/auth/login",
      remoteAddress: "10.0.0.1",
      cookies: { known_device: `${device.slice(0, -2)}xx` },
      payload: { email: "me@example.com", password: "correct-password" },
    });
    expect(tampered.statusCode).toBe(429);

    // A known browser has its own small budget for wrong passwords.
    for (let i = 0; i < 10; i++) expect((await owner("POST", "/auth/login", { email: "me@example.com", password: "typo" })).statusCode).toBe(401);
    expect((await owner("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).statusCode).toBe(429);
  });

  it("counts IPv6 addresses by their /64", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    await app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "correct-password" } });
    const from = (remoteAddress: string, password: string) =>
      app.inject({ method: "POST", url: "/auth/login", remoteAddress, payload: { email: "me@example.com", password } });
    for (let i = 0; i < 10; i++) expect((await from(`2001:db8:1:2::${i + 1}`, "wrong-guess")).statusCode).toBe(401);
    expect((await from("2001:db8:1:2:ffff::1", "correct-password")).statusCode).toBe(429);
    expect((await from("2001:db8:1:3::1", "correct-password")).statusCode).toBe(200);
  });

  it("second-factor codes: blocks escalate, per browser, and the app hears about blocks and new factors", async () => {
    const events: { kind: string }[] = [];
    const { app } = buildTestApp("single", {
      mfa: { key: randomBytes(32), issuer: "Test App", webauthn, required: () => true },
      onSecurityEvent: (e) => void events.push(e),
    });
    await app.ready();
    const owner = browser(app);
    await owner("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const { secret } = (await owner("POST", "/auth/mfa/totp/setup")).json();
    await owner("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret) });
    expect(owner.jar.has("known_device")).toBe(true);
    await owner("POST", "/auth/logout");

    const attacker = browser(app, "10.6.6.6");
    const now = Date.now();
    let t = now;
    vi.spyOn(Date, "now").mockImplementation(() => t);
    try {
      const blockFor = async () => {
        await attacker("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
        for (let i = 0; i < 10; i++) await attacker("POST", "/auth/mfa/verify/totp", { code: "000000" });
        return Number((await attacker("POST", "/auth/mfa/verify/totp", { code: "000000" })).headers["retry-after"]);
      };
      expect(await blockFor()).toBe(15 * 60);
      t += 15 * 60_000 + 1000;
      expect(await blockFor()).toBe(30 * 60);

      // The owner's known browser isn't blocked by the attacker's tries.
      await owner("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
      expect((await owner("POST", "/auth/mfa/verify/totp", { code: codeFor(secret, 1) })).json()).toEqual({ status: "logged_in" });
    } finally {
      vi.restoreAllMocks();
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(events.map((e) => e.kind)).toEqual(["factor-added", "mfa-blocked", "mfa-blocked"]);
  });

  it("recovery codes are stored as HMACs; codes stored the old way still work", async () => {
    const { app, db } = buildTestApp("single", { mfa: { key: randomBytes(32), issuer: "Test App", webauthn, required: () => true } });
    await app.ready();
    const b = browser(app);
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const { secret } = (await b("POST", "/auth/mfa/totp/setup")).json();
    const { recoveryCodes } = (await b("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret) })).json();
    const row = db
      .select()
      .from(schema.userMfaFactor)
      .all()
      .find((r) => r.kind === "recovery")!;
    const stored = JSON.parse(row.codes!) as string[];
    expect(stored.every((h) => h.startsWith("h1:"))).toBe(true);

    // A row from before: plain sha256 hex.
    const { createHash } = await import("node:crypto");
    const legacy = "abcde-fghjk";
    db.update(schema.userMfaFactor)
      .set({ codes: JSON.stringify([createHash("sha256").update("abcdefghjk").digest("hex"), ...stored]) })
      .run();
    const use = async (code: string) => {
      const c = browser(app);
      await c("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
      return (await c("POST", "/auth/mfa/verify/recovery", { code })).statusCode;
    };
    expect(await use(legacy)).toBe(200);
    expect(await use(legacy)).toBe(401);
    expect(await use(recoveryCodes[0])).toBe(200);
  });

  it("reports logins, failures, blocks, second factors and vault events for an audit trail", async () => {
    const events: { action: string; outcome: string; userId?: number; email?: string; ip: string; detail?: string }[] = [];
    const onAudit = (e: (typeof events)[number]) => void events.push(e);
    const { app } = buildTestApp(
      "single",
      { onAudit, signup: "closed", loginLimits: { perAccountIp: 2 }, mfa: { key: randomBytes(32), issuer: "Test App", webauthn, required: () => true } },
      { onAudit },
    );
    await app.ready();
    const b = browser(app, "10.1.1.1");
    await b("POST", "/auth/login", { email: "Me@example.com", password: "correct-password" });
    const { secret } = (await b("POST", "/auth/mfa/totp/setup")).json();
    await b("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret) });
    await b("POST", "/vault/unlock", { password: "passphrase" });
    await b("POST", "/vault/lock");
    await b("POST", "/vault/unlock", { password: "wrong-guess" });
    await b("POST", "/auth/logout");
    const stranger = browser(app, "10.6.6.6");
    await stranger("POST", "/auth/login", { email: "me@example.com", password: "x1" });
    await stranger("POST", "/auth/login", { email: "nobody@example.com", password: "x2" });
    await stranger("POST", "/auth/login", { email: "me@example.com", password: "x3" });
    await stranger("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    await stranger("POST", "/auth/mfa/verify/totp", { code: "000000" });

    expect(events.map((e) => [e.action, e.outcome, e.userId ?? null, e.detail ?? null])).toEqual([
      ["login.password", "ok", 1, "second step setup"],
      ["login", "ok", 1, "local"],
      ["mfa.factor-added", "ok", 1, "totp"],
      ["vault.unlock", "ok", 1, "passphrase"],
      ["vault.lock", "ok", 1, null],
      ["vault.unlock", "failed", 1, "passphrase"],
      ["logout", "ok", 1, null],
      ["login.password", "failed", 1, "wrong password"],
      ["login.password", "failed", null, "no such account"],
      ["login.password", "failed", 1, "wrong password"],
      ["login.password", "blocked", 1, null],
    ]);
    expect(events[7]).toMatchObject({ email: "me@example.com", ip: "10.6.6.6" });
    expect(events[8]!.email).toBe("nobody@example.com");
    // The stranger never got past the password, so there was no second step to fail.
    expect(events.some((e) => e.action === "login.mfa")).toBe(false);
  });

  it("names a new account after the email's local part, never the address; accounts can be renamed", async () => {
    const { app, db } = buildTestApp("single");
    await app.ready();
    await app.inject({ method: "POST", url: "/auth/login", payload: { email: "jan.novak@example.com", password: "correct-password" } });
    const accounts = createAccountStore(db);
    expect((await accounts.list())[0]!.displayName).toBe("jan.novak");
    expect(await accounts.setDisplayName(1, "  Jan Novák ")).toEqual({ ok: true });
    expect((await accounts.list())[0]!.displayName).toBe("Jan Novák");
    expect(await accounts.setDisplayName(99, "X")).toEqual({ error: "not-found" });
  });

  it("an invite link sets a password once even when two requests race, and ends earlier logins", async () => {
    const { app, db, sessionCache } = buildTestApp("single", { signup: "closed" });
    await app.ready();
    await app.inject({ method: "POST", url: "/auth/login", payload: { email: "owner@example.com", password: "correct-password" } });
    const accounts = createAccountStore(db, { sessionCache });
    const created = await accounts.create({ email: "member@example.com", password: "temporary1", displayName: "M" });
    const member = browser(app);
    await member("POST", "/auth/login", { email: "member@example.com", password: "temporary1" });
    // Admin-set temporary password: replace it before anything else works.
    expect((await member("POST", "/auth/password", { currentPassword: "temporary1", newPassword: "member-password" })).statusCode).toBe(200);
    expect((await member("GET", "/whoami")).statusCode).toBe(200);
    const { token } = createInviteStore(db).issue("id" in created ? created.id : 0);
    await new Promise((r) => setTimeout(r, 5));

    const accept = (password: string) => app.inject({ method: "POST", url: `/auth/invites/${token}/accept`, payload: { password } });
    const results = await Promise.all([accept("first-password"), accept("second-password")]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    expect((await member("GET", "/whoami")).statusCode).toBe(401);
  });
});

describe("mode: single - one-tap passkey login of a remembered browser", () => {
  const webauthn = { rpID: "localhost", rpName: "Test App", origin: "http://localhost:5173" };
  const PRF_OUT = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

  /** One browser with a cookie jar: the session and the known-device cookie, like a real one. */
  function browser(app: ReturnType<typeof buildTestApp>["app"], jar: Record<string, string> = {}) {
    const request = async (method: "GET" | "POST", url: string, payload?: unknown) => {
      const res = await app.inject({ method, url, cookies: { ...jar }, ...(payload === undefined ? {} : { payload: payload as object }) });
      for (const c of res.cookies as { name: string; value: string; maxAge?: number }[]) {
        if (c.value && c.maxAge !== 0) jar[c.name] = c.value;
        else delete jar[c.name];
      }
      return res;
    };
    return Object.assign(request, { jar });
  }

  /** Logs in with the password, unlocks and adds a vault passkey; returns that browser. */
  async function remembered(app: ReturnType<typeof buildTestApp>["app"], email: string, credentialId: string) {
    const b = browser(app);
    expect((await b("POST", "/auth/login", { email, password: "correct-password" })).json()).toEqual({ status: "logged_in" });
    expect(b.jar.known_device).toBeTruthy();
    await b("POST", "/vault/unlock", { password: "passphrase" });
    vi.mocked(createPasskeyRegistrationChallenge).mockResolvedValueOnce({ options: { challenge: "reg" } as never, challenge: "reg", prfSalt: "c2FsdA" });
    await b("POST", "/vault/methods/passkey/register-options");
    vi.mocked(verifyPasskeyRegistration).mockResolvedValueOnce({ credentialId, publicKey: Buffer.from(`pk-${credentialId}`), counter: 0 });
    expect((await b("POST", "/vault/methods/passkey", { response: {}, prfOutput: PRF_OUT, label: "Phone" })).statusCode).toBe(200);
    return b;
  }

  /** A fresh browser that only kept the known-device cookie (logged out, session gone). */
  const returning = (app: ReturnType<typeof buildTestApp>["app"], from: { jar: Record<string, string> }) =>
    browser(app, { known_device: from.jar.known_device! });

  async function start(b: ReturnType<typeof browser>, credentialIds: string[]) {
    vi.mocked(createPasskeyAuthenticationChallenge).mockResolvedValueOnce({
      options: { challenge: "login", allowCredentials: credentialIds.map((id) => ({ id, type: "public-key" })) } as never,
      challenge: "login",
      prfSaltByCredentialId: {},
    });
    return b("POST", "/auth/passkey/options");
  }

  it("greets the remembered account and logs in and unlocks with one passkey tap", async () => {
    const { app } = buildTestApp("single", { passkeyLogin: { webauthn } });
    await app.ready();
    expect((await browser(app)("GET", "/auth/remembered")).json()).toEqual({ remembered: false });
    const first = await remembered(app, "jana@example.com", "cred-jana");

    const b = returning(app, first);
    expect((await b("GET", "/auth/remembered")).json()).toEqual({ remembered: true, name: "jana", passkey: true });
    expect((await b("GET", "/whoami")).statusCode).toBe(401);

    expect((await start(b, ["cred-jana"])).statusCode).toBe(200);
    const [, credentials, options] = vi.mocked(createPasskeyAuthenticationChallenge).mock.lastCall!;
    expect(credentials).toEqual([{ credentialId: "cred-jana", prfSalt: Buffer.from("c2FsdA", "base64url") }]);
    expect(options).toEqual({ userVerification: "required" });

    vi.mocked(verifyPasskeyAuthentication).mockResolvedValueOnce({ newCounter: 0 });
    expect((await b("POST", "/auth/passkey", { response: { id: "cred-jana" }, prfOutput: PRF_OUT })).json()).toEqual({ status: "logged_in", unlocked: true });
    expect((await b("GET", "/whoami")).statusCode).toBe(200);
    expect((await b("GET", "/secret")).statusCode).toBe(200);
  });

  it("a password change forgets remembered browsers (device epoch)", async () => {
    const { app, db } = buildTestApp("single", { passkeyLogin: { webauthn } });
    await app.ready();
    const first = await remembered(app, "jana@example.com", "cred-jana");
    const b = returning(app, first);
    expect((await b("GET", "/auth/remembered")).json()).toEqual({ remembered: true, name: "jana", passkey: true });

    expect((await first("POST", "/auth/password", { currentPassword: "correct-password", newPassword: "a-new-password-1" })).statusCode).toBe(200);
    // The pre-rotation device cookie no longer names a remembered account here.
    expect((await b("GET", "/auth/remembered")).json()).toEqual({ remembered: false });
    expect((await b("POST", "/auth/passkey/options")).statusCode).toBe(404);
    expect(db.select({ epoch: schema.user.devicesEpoch }).from(schema.user).where(eq(schema.user.email, "jana@example.com")).get()?.epoch).toBeGreaterThan(0);
  });

  it("logs in but leaves the vault locked without a matching PRF output", async () => {
    const { app } = buildTestApp("single", { passkeyLogin: { webauthn } });
    await app.ready();
    const b = returning(app, await remembered(app, "jana@example.com", "cred-jana"));
    await start(b, ["cred-jana"]);
    vi.mocked(verifyPasskeyAuthentication).mockResolvedValueOnce({ newCounter: 0 });
    expect((await b("POST", "/auth/passkey", { response: { id: "cred-jana" }, prfOutput: "d3Jvbmc" })).json()).toEqual({
      status: "logged_in",
      unlocked: false,
    });
    expect((await b("GET", "/whoami")).statusCode).toBe(200);
    expect((await b("GET", "/secret")).statusCode).toBe(423);
  });

  it("refuses another account's passkey, a failed verification, a reused challenge and a disabled account", async () => {
    const { app, db } = buildTestApp("single", { passkeyLogin: { webauthn } });
    await app.ready();
    const jana = await remembered(app, "jana@example.com", "cred-jana");
    await remembered(app, "petr@example.com", "cred-petr");
    const b = returning(app, jana);

    await start(b, ["cred-jana"]);
    vi.mocked(verifyPasskeyAuthentication).mockResolvedValue({ newCounter: 0 });
    expect((await b("POST", "/auth/passkey", { response: { id: "cred-petr" }, prfOutput: PRF_OUT })).statusCode).toBe(401);
    // One try per challenge.
    expect((await b("POST", "/auth/passkey", { response: { id: "cred-jana" }, prfOutput: PRF_OUT })).statusCode).toBe(400);

    await start(b, ["cred-jana"]);
    vi.mocked(verifyPasskeyAuthentication).mockRejectedValueOnce(new Error("user not verified"));
    expect((await b("POST", "/auth/passkey", { response: { id: "cred-jana" } })).statusCode).toBe(401);
    expect((await b("GET", "/whoami")).statusCode).toBe(401);

    await createAccountStore(db).disable(1);
    expect((await b("GET", "/auth/remembered")).json()).toEqual({ remembered: false });
    await start(b, ["cred-jana"]);
    // Disabling bumps the device epoch: this browser is forgotten before the disabled check matters.
    expect((await b("POST", "/auth/passkey", { response: { id: "cred-jana" }, prfOutput: PRF_OUT })).statusCode).toBe(400);
    vi.mocked(verifyPasskeyAuthentication).mockReset();
  });

  it("needs the cookie, and forgets it on request", async () => {
    const { app } = buildTestApp("single", { passkeyLogin: { webauthn } });
    await app.ready();
    expect((await browser(app)("POST", "/auth/passkey/options")).statusCode).toBe(404);
    const b = returning(app, await remembered(app, "jana@example.com", "cred-jana"));
    // A forged cookie names nobody.
    expect((await browser(app, { known_device: "1.1.x.forged" })("GET", "/auth/remembered")).json()).toEqual({ remembered: false });

    await start(b, ["cred-jana"]);
    expect((await b("POST", "/auth/forget")).json()).toEqual({ status: "forgotten" });
    expect(b.jar.known_device).toBeUndefined();
    expect((await b("GET", "/auth/remembered")).json()).toEqual({ remembered: false });
    expect((await b("POST", "/auth/passkey", { response: { id: "cred-jana" }, prfOutput: PRF_OUT })).statusCode).toBe(400);
  });

  it("blocks the browser after repeated failures", async () => {
    const { app } = buildTestApp("single", { passkeyLogin: { webauthn }, loginLimits: { perAccountIp: 2 } });
    await app.ready();
    const b = returning(app, await remembered(app, "jana@example.com", "cred-jana"));
    for (let i = 0; i < 2; i++) {
      await start(b, ["cred-jana"]);
      expect((await b("POST", "/auth/passkey", { response: { id: "cred-unknown" } })).statusCode).toBe(401);
    }
    expect((await b("POST", "/auth/passkey/options")).statusCode).toBe(429);
  });

  it("a login passkey (second factor) logs in too, without unlocking", async () => {
    const { app } = buildTestApp("single", { passkeyLogin: { webauthn }, mfa: { key: randomBytes(32), issuer: "Test App", webauthn } });
    await app.ready();
    const first = browser(app);
    await first("POST", "/auth/login", { email: "jana@example.com", password: "correct-password" });
    await first("POST", "/auth/mfa/passkey/options");
    vi.mocked(verifyPasskeyRegistration).mockResolvedValueOnce({ credentialId: "cred-key", publicKey: Buffer.from("pk"), counter: 3 });
    expect((await first("POST", "/auth/mfa/passkey", { response: { id: "cred-key" }, password: "correct-password" })).statusCode).toBe(200);

    const b = returning(app, first);
    expect((await b("GET", "/auth/remembered")).json()).toEqual({ remembered: true, name: "jana", passkey: true });
    await start(b, ["cred-key"]);
    expect(vi.mocked(createPasskeyAuthenticationChallenge).mock.lastCall![1]).toEqual([{ credentialId: "cred-key", prfSalt: null }]);
    // A counter that didn't go up: a cloned authenticator.
    vi.mocked(verifyPasskeyAuthentication).mockResolvedValueOnce({ newCounter: 3 });
    expect((await b("POST", "/auth/passkey", { response: { id: "cred-key" } })).statusCode).toBe(401);
    await start(b, ["cred-key"]);
    vi.mocked(verifyPasskeyAuthentication).mockResolvedValueOnce({ newCounter: 4 });
    expect((await b("POST", "/auth/passkey", { response: { id: "cred-key" } })).json()).toEqual({ status: "logged_in", unlocked: false });
    expect((await b("GET", "/whoami")).statusCode).toBe(200);
  });

  it("is off unless configured", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const b = returning(app, await remembered(app, "jana@example.com", "cred-jana"));
    expect((await b("GET", "/auth/remembered")).json()).toEqual({ remembered: false });
    expect((await b("POST", "/auth/passkey/options")).statusCode).toBe(404);
    expect((await b("POST", "/auth/passkey/discoverable/options")).statusCode).toBe(404);
  });

  it("usernameless: a fresh browser logs in with a discoverable passkey, no account picked beforehand", async () => {
    const { app } = buildTestApp("single", { passkeyLogin: { webauthn } });
    await app.ready();
    await remembered(app, "jana@example.com", "cred-jana");

    const b = browser(app); // no cookies at all: a new device
    vi.mocked(createPasskeyAuthenticationChallenge).mockResolvedValueOnce({
      options: { challenge: "disc" } as never,
      challenge: "disc",
      prfSaltByCredentialId: {},
    });
    expect((await b("POST", "/auth/passkey/discoverable/options")).statusCode).toBe(200);
    const [, credentials, options] = vi.mocked(createPasskeyAuthenticationChallenge).mock.lastCall!;
    expect(credentials).toEqual([]);
    expect(options).toEqual({ userVerification: "required" });

    // One try per challenge: an unknown credential burns it.
    vi.mocked(verifyPasskeyAuthentication).mockResolvedValueOnce({ newCounter: 0 });
    expect((await b("POST", "/auth/passkey/discoverable", { response: { id: "cred-other" } })).statusCode).toBe(401);
    expect((await b("POST", "/auth/passkey/discoverable", { response: { id: "cred-jana" } })).statusCode).toBe(400);

    vi.mocked(createPasskeyAuthenticationChallenge).mockResolvedValueOnce({
      options: { challenge: "disc" } as never,
      challenge: "disc",
      prfSaltByCredentialId: {},
    });
    await b("POST", "/auth/passkey/discoverable/options");
    vi.mocked(verifyPasskeyAuthentication).mockResolvedValueOnce({ newCounter: 0 });
    expect((await b("POST", "/auth/passkey/discoverable", { response: { id: "cred-jana" } })).json()).toEqual({ status: "logged_in", unlocked: false });
    expect((await b("GET", "/whoami")).statusCode).toBe(200);
    // The passkey login stamped its second-factor fact for policy step-up checks.
    expect((await b("GET", "/whoami")).json()).toMatchObject({ auth: { mfa: true, emailVerified: false } });
    expect(typeof (await b("GET", "/whoami")).json().auth.authenticatedAt).toBe("number");
    // Logged in, vault still locked (no PRF salts were known beforehand).
    expect((await b("GET", "/secret")).statusCode).toBe(423);
    // And this browser is now a known device for the account.
    expect(b.jar.known_device).toBeTruthy();
  });
});

describe("email links: password reset, verification, email change", () => {
  function browser(app: ReturnType<typeof buildTestApp>["app"]) {
    const jar = new Map<string, string>();
    const call = async (method: "GET" | "POST", url: string, payload?: unknown) => {
      const res = await app.inject({ method, url, cookies: Object.fromEntries(jar), ...(payload === undefined ? {} : { payload: payload as object }) });
      for (const c of res.cookies) c.value ? jar.set(c.name, c.value) : jar.delete(c.name);
      return res;
    };
    return Object.assign(call, { jar });
  }

  function mailApp() {
    const mails: { kind: string; email: string; newEmail?: string; token: string }[] = [];
    const built = buildTestApp("single", { emailTokens: { deliver: (mail) => void mails.push(mail) } });
    return { ...built, mails };
  }

  it("a reset link sets a new login password, ends other logins, and leaves the vault passphrase alone", async () => {
    const { app, mails } = mailApp();
    await app.ready();
    const mine = browser(app);
    await mine("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    await mine("POST", "/vault/unlock", { password: "vault-passphrase" });
    const copy = browser(app);
    copy.jar.set("session", mine.jar.get("session")!);
    expect((await copy("GET", "/whoami")).statusCode).toBe(200);

    const before = mails.length;
    // Unknown accounts get the same answer, and no mail.
    expect((await mine("POST", "/auth/password-reset/request", { email: "nobody@example.com" })).json()).toEqual({ status: "ok" });
    expect(mails.length).toBe(before);
    expect((await mine("POST", "/auth/password-reset/request", { email: "ME@example.com" })).json()).toEqual({ status: "ok" });
    const reset = mails.find((m) => m.kind === "reset")!;
    expect(reset.email).toBe("me@example.com");

    const fresh = browser(app);
    expect((await fresh("POST", "/auth/password-reset/confirm", { token: "bogus", password: "password2" })).statusCode).toBe(404);
    expect((await fresh("POST", "/auth/password-reset/confirm", { token: reset.token, password: "password2" })).json()).toEqual({ status: "changed" });
    // One-time: the same link can't set another password.
    expect((await fresh("POST", "/auth/password-reset/confirm", { token: reset.token, password: "password3" })).statusCode).toBe(404);
    // The copied cookie's login ended everywhere.
    expect((await copy("GET", "/whoami")).statusCode).toBe(401);
    // Old login password out, new one in — and the vault passphrase is untouched.
    expect((await fresh("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).statusCode).toBe(401);
    expect((await fresh("POST", "/auth/login", { email: "me@example.com", password: "password2" })).statusCode).toBe(200);
    expect((await fresh("POST", "/vault/unlock", { password: "vault-passphrase" })).statusCode).toBe(200);
  });

  it("an email sign-in link logs in (vault locked), once — and unknown emails get the same answer, no mail", async () => {
    const { app, mails } = mailApp();
    await app.ready();
    const mine = browser(app);
    await mine("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });

    const before = mails.length;
    expect((await mine("POST", "/auth/email-login/request", { email: "nobody@example.com" })).json()).toEqual({ status: "ok" });
    expect(mails.length).toBe(before);
    expect((await mine("POST", "/auth/email-login/request", { email: "me@example.com" })).json()).toEqual({ status: "ok" });
    const link = mails.find((m) => m.kind === "login")!;
    expect(link.email).toBe("me@example.com");

    const fresh = browser(app);
    expect((await fresh("POST", "/auth/email-login/confirm", { token: "bogus" })).statusCode).toBe(404);
    expect((await fresh("POST", "/auth/email-login/confirm", { token: link.token })).json()).toEqual({ status: "logged_in" });
    // Logged in, vault locked — the link stands in for the password, never for the passphrase.
    expect((await fresh("GET", "/whoami")).statusCode).toBe(200);
    expect((await fresh("GET", "/secret")).statusCode).toBe(423);
    // One-time: the same link can't log in twice.
    const again = browser(app);
    expect((await again("POST", "/auth/email-login/confirm", { token: link.token })).statusCode).toBe(404);
    expect((await again("GET", "/whoami")).statusCode).toBe(401);
  });

  it("an email sign-in link never stands in for a second factor", async () => {
    const mails: { kind: string; token: string }[] = [];
    const webauthn = { rpID: "localhost", rpName: "Test App", origin: "http://localhost:5173" };
    const { app } = buildTestApp("single", {
      mfa: { key: randomBytes(32), issuer: "Test App", webauthn, required: () => true },
      emailTokens: { deliver: (mail) => void mails.push(mail) },
    });
    await app.ready();
    const b = browser(app);
    // Enrol a TOTP factor (forced setup, as in the MFA tests).
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const { secret } = (await b("POST", "/auth/mfa/totp/setup")).json();
    const codeFor = (s: string, offset = 0) => totpCode(base32Decode(s), totpStep(Date.now()) + offset);
    expect((await b("POST", "/auth/mfa/totp/confirm", { code: codeFor(secret) })).json().status).toBe("logged_in");
    await b("POST", "/auth/logout");

    await b("POST", "/auth/email-login/request", { email: "me@example.com" });
    const link = mails.find((m) => m.kind === "login")!;
    const fresh = browser(app);
    expect((await fresh("POST", "/auth/email-login/confirm", { token: link.token })).json()).toEqual({ status: "mfa_required", factors: ["totp"] });
    expect((await fresh("GET", "/whoami")).statusCode).toBe(401); // half logged in, like after a password
    expect((await fresh("POST", "/auth/mfa/verify/totp", { code: codeFor(secret, 1) })).json()).toEqual({ status: "logged_in" });
    expect((await fresh("GET", "/whoami")).statusCode).toBe(200);
  });

  it("verification: signup is offered a link to its own address, confirming proves it", async () => {
    const { app, mails } = mailApp();
    await app.ready();
    const mine = browser(app);
    await mine("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    expect((await mine("GET", "/auth/status")).json()).toMatchObject({ email: "me@example.com", emailVerified: false });
    const verify = mails.find((m) => m.kind === "verify")!;
    expect(verify.email).toBe("me@example.com");
    const fresh = browser(app);
    expect((await fresh("POST", "/auth/email/verification/confirm", { token: verify.token })).json()).toEqual({ status: "verified" });
    expect((await fresh("POST", "/auth/email/verification/confirm", { token: verify.token })).statusCode).toBe(404);
    expect((await mine("GET", "/auth/status")).json()).toMatchObject({ emailVerified: true });
  });

  it("changing email: password re-typed, link to the new address moves the account and ends other logins", async () => {
    // Closed signup, so logging in with the old address afterwards is a refusal, not a fresh account.
    const mails: { kind: string; email: string; newEmail?: string; token: string }[] = [];
    const { app } = buildTestApp("single", { signup: "closed", emailTokens: { deliver: (mail) => void mails.push(mail) } });
    await app.ready();
    const mine = browser(app);
    await mine("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const copy = browser(app);
    copy.jar.set("session", mine.jar.get("session")!);

    expect((await mine("POST", "/auth/email/change/request", { newEmail: "new@example.com", currentPassword: "wrong" })).statusCode).toBe(401);
    expect((await mine("POST", "/auth/email/change/request", { newEmail: "new@example.com", currentPassword: "correct-password" })).json()).toEqual({
      status: "ok",
    });
    const change = mails.find((m) => m.kind === "change-email")!;
    expect(change.email).toBe("new@example.com");
    expect(change.newEmail).toBe("new@example.com");

    const fresh = browser(app);
    expect((await fresh("POST", "/auth/email/change/confirm", { token: change.token })).json()).toEqual({ status: "changed" });
    expect((await copy("GET", "/whoami")).statusCode).toBe(401);
    expect((await fresh("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).statusCode).toBe(401);
    expect((await fresh("POST", "/auth/login", { email: "new@example.com", password: "correct-password" })).statusCode).toBe(200);
    expect((await fresh("GET", "/auth/status")).json()).toMatchObject({ email: "new@example.com", emailVerified: true });
  });

  it("the routes are off unless email delivery is configured", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const b = browser(app);
    expect((await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).statusCode).toBe(200);
    expect((await b("POST", "/auth/password-reset/request", { email: "me@example.com" })).statusCode).toBe(404);
    expect((await b("POST", "/auth/email/verification/request")).statusCode).toBe(404);
    expect((await b("POST", "/auth/email/change/request", { newEmail: "x@example.com", currentPassword: "correct-password" })).statusCode).toBe(404);
  });
});

describe("db-backed sessions: list, revoke one, revoke others", () => {
  function browser(app: ReturnType<typeof buildTestApp>["app"]) {
    const jar = new Map<string, string>();
    const call = async (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown) => {
      const res = await app.inject({ method, url, cookies: Object.fromEntries(jar), ...(payload === undefined ? {} : { payload: payload as object }) });
      for (const c of res.cookies) c.value ? jar.set(c.name, c.value) : jar.delete(c.name);
      return res;
    };
    return Object.assign(call, { jar });
  }

  it("lists both logins, revokes the other device, and can't touch another account's session", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const a = browser(app);
    await a("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const b = browser(app);
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const other = browser(app);
    await other("POST", "/auth/login", { email: "other@example.com", password: "correct-password" });
    const otherSessions = (await other("GET", "/auth/sessions")).json().sessions;
    expect(otherSessions).toHaveLength(1);

    // Another account's row id is not theirs to revoke.
    expect((await a("DELETE", `/auth/sessions/${otherSessions[0].id}`)).statusCode).toBe(404);
    expect((await other("GET", "/whoami")).statusCode).toBe(200);

    // A plain password login carries no second-factor fact.
    expect((await a("GET", "/whoami")).json()).toMatchObject({ auth: { mfa: false, emailVerified: false } });
    const mine = (await a("GET", "/auth/sessions")).json().sessions;
    expect(mine).toHaveLength(2);
    expect(mine.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect(mine[0]).toMatchObject({ authAt: expect.any(String), lastSeenAt: expect.any(String) });
    const bRow = mine.find((s: { current: boolean }) => !s.current);
    expect((await a("DELETE", `/auth/sessions/${bRow.id}`)).json()).toMatchObject({ status: "revoked", current: false });
    // The revoked device's copied cookie no longer counts; this one still does.
    expect((await b("GET", "/whoami")).statusCode).toBe(401);
    expect((await a("GET", "/whoami")).statusCode).toBe(200);
    expect((await a("GET", "/auth/sessions")).json().sessions).toHaveLength(1);
  });

  it("revoke-others ends every other login and keeps this one", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const a = browser(app);
    await a("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const b = browser(app);
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    expect((await a("POST", "/auth/sessions/revoke-others")).json()).toEqual({ status: "revoked_others" });
    expect((await b("GET", "/whoami")).statusCode).toBe(401);
    expect((await a("GET", "/whoami")).statusCode).toBe(200);
    expect((await a("GET", "/auth/sessions")).json().sessions).toHaveLength(1);
  });

  it("logout ends the recorded session too", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const a = browser(app);
    await a("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const copy = browser(app);
    copy.jar.set("session", a.jar.get("session")!);
    await a("POST", "/auth/logout");
    expect((await copy("GET", "/whoami")).statusCode).toBe(401);
    const again = browser(app);
    await again("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    expect((await again("GET", "/auth/sessions")).json().sessions).toHaveLength(1);
  });
});

describe("password policy on the routes", () => {
  function browser(app: ReturnType<typeof buildTestApp>["app"]) {
    const jar = new Map<string, string>();
    const call = async (method: "GET" | "POST", url: string, payload?: unknown) => {
      const res = await app.inject({ method, url, cookies: Object.fromEntries(jar), ...(payload === undefined ? {} : { payload: payload as object }) });
      for (const c of res.cookies) c.value ? jar.set(c.name, c.value) : jar.delete(c.name);
      return res;
    };
    return Object.assign(call, { jar });
  }

  it("refuses a common password at signup without creating the account", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const b = browser(app);
    const refused = await b("POST", "/auth/login", { email: "me@example.com", password: "password123" });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/too commonly used/);
    // Not created: the same email can still sign up properly.
    expect((await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" })).statusCode).toBe(200);
  });

  it("honours an app minimum length and breached checker", async () => {
    const { app } = buildTestApp("single", {
      passwordPolicy: { minLength: 12, breached: (pw: string) => pw === "breached-but-long" },
    });
    await app.ready();
    const b = browser(app);
    expect((await b("POST", "/auth/login", { email: "a@example.com", password: "correct-pw" })).json()).toMatchObject({
      error: "choose a password of at least 12 characters",
    });
    expect((await b("POST", "/auth/login", { email: "a@example.com", password: "breached-but-long" })).json()).toMatchObject({
      error: expect.stringMatching(/data breaches/),
    });
    expect((await b("POST", "/auth/login", { email: "a@example.com", password: "correct-password" })).statusCode).toBe(200);
    // Changing to a breached one is refused too (after the current password checks out).
    const change = await b("POST", "/auth/password", { currentPassword: "correct-password", newPassword: "breached-but-long" });
    expect(change.statusCode).toBe(400);
    expect(change.json().error).toMatch(/data breaches/);
  });

  it("upgrades a weak-parameter hash at login", async () => {
    const { app, db } = buildTestApp("single");
    await app.ready();
    const weak = await argonHash("correct-password", { memoryCost: 1024, timeCost: 1, parallelism: 1 });
    const [created] = await db.insert(schema.user).values({ displayName: "Old", email: "old@example.com", createdAt: new Date() }).returning();
    await db.insert(schema.userIdentity).values({ userId: created!.id, provider: "local", passwordHash: weak });
    const b = browser(app);
    expect((await b("POST", "/auth/login", { email: "old@example.com", password: "correct-password" })).statusCode).toBe(200);
    const [identity] = await db.select().from(schema.userIdentity).where(eq(schema.userIdentity.userId, created!.id));
    expect(identity!.passwordHash).toContain("m=65536");
    expect(identity!.passwordHash).not.toBe(weak);
  });
});

describe("cross-site guard (webOrigins)", () => {
  const origins = ["https://app.example"];

  it("refuses a forged Origin on login and on protected routes, allows ours and header-less clients", async () => {
    const { app } = buildTestApp("single", { webOrigins: origins }, { webOrigins: origins }, { origins });
    await app.ready();
    const login = (origin?: string, email = "me@example.com") =>
      app.inject({
        method: "POST",
        url: "/auth/login",
        ...(origin ? { headers: { origin } } : {}),
        payload: { email, password: "correct-password" },
      });

    // Forged: refused before the login handler runs (no account created by it).
    expect((await login("https://evil.example")).statusCode).toBe(403);
    expect((await login("null")).statusCode).toBe(403);
    // Ours, and no-Origin (non-browser) clients, pass.
    const ok = await login("https://app.example");
    expect(ok.statusCode).toBe(200);
    expect((await login(undefined, "two@example.com")).statusCode).toBe(200);
    // Safe methods are untouched whatever the Origin.
    expect((await app.inject({ method: "GET", url: "/auth/status", headers: { origin: "https://evil.example" } })).statusCode).toBe(200);

    // Protected routes: requireAuth's guard (and the vault routes' own) refuse equally.
    const cookie = ok.cookies.find((c) => c.name === "session")!;
    const forged = await app.inject({
      method: "POST",
      url: "/vault/unlock",
      cookies: { [cookie.name]: cookie.value },
      headers: { origin: "https://evil.example" },
      payload: { password: "correct-passphrase" },
    });
    expect(forged.statusCode).toBe(403);
    const allowed = await app.inject({
      method: "POST",
      url: "/vault/unlock",
      cookies: { [cookie.name]: cookie.value },
      headers: { origin: "https://app.example" },
      payload: { password: "correct-passphrase" },
    });
    expect(allowed.statusCode).toBe(200);
  });

  it("is off when origins aren't configured (the old behaviour)", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const res = await app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { origin: "https://evil.example" },
      payload: { email: "me@example.com", password: "correct-password" },
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("api tokens", () => {
  function browser(app: ReturnType<typeof buildTestApp>["app"]) {
    const jar = new Map<string, string>();
    const call = async (method: "GET" | "POST" | "DELETE", url: string, payload?: unknown, headers?: Record<string, string>) => {
      const res = await app.inject({
        method,
        url,
        cookies: Object.fromEntries(jar),
        ...(headers ? { headers } : {}),
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
      for (const c of res.cookies) c.value ? jar.set(c.name, c.value) : jar.delete(c.name);
      return res;
    };
    return Object.assign(call, { jar });
  }
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  it("a personal token authenticates as its owner until revoked; the list never shows secrets", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const b = browser(app);
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    // A bare cookie can't mint a lasting credential: the login password is re-asked.
    expect((await b("POST", "/auth/api-tokens", { name: "ci" })).statusCode).toBe(401);
    expect((await b("POST", "/auth/api-tokens", { name: "ci", password: "not-the-password" })).statusCode).toBe(401);
    const created = (await b("POST", "/auth/api-tokens", { name: "ci", password: "correct-password" })).json();
    expect(created.token).toMatch(/^hake_/);
    expect(created.expiresAt).toBeNull();

    const list = (await b("GET", "/auth/api-tokens")).json().tokens;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: "ci", lastUsedAt: null });
    expect(JSON.stringify(list)).not.toContain(created.token);

    expect((await b("GET", "/token-whoami", undefined, bearer(created.token))).json()).toMatchObject({ userId: 1, sessionId: `token:${created.id}` });
    expect((await b("GET", "/token-whoami", undefined, bearer("hake_bogus"))).statusCode).toBe(401);
    expect((await b("GET", "/token-whoami")).statusCode).toBe(401);

    expect((await b("DELETE", `/auth/api-tokens/${created.id}`)).json()).toEqual({ status: "revoked" });
    expect((await b("GET", "/token-whoami", undefined, bearer(created.token))).statusCode).toBe(401);
    expect((await b("GET", "/auth/api-tokens")).json().tokens).toHaveLength(0);
    // Not idempotent-looking on purpose: revoking again (or someone else's) is a 404.
    expect((await b("DELETE", `/auth/api-tokens/${created.id}`)).statusCode).toBe(404);
  });

  it("changing the login password revokes every token minted under the old one", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const b = browser(app);
    await b("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    const { token } = (await b("POST", "/auth/api-tokens", { name: "ci", password: "correct-password" })).json();
    expect((await b("GET", "/token-whoami", undefined, bearer(token))).statusCode).toBe(200);

    expect((await b("POST", "/auth/password", { currentPassword: "correct-password", newPassword: "newpassword1" })).statusCode).toBe(200);
    expect((await b("GET", "/token-whoami", undefined, bearer(token))).statusCode).toBe(401);
    expect((await b("GET", "/auth/api-tokens")).json().tokens).toHaveLength(0);
  });

  it("service accounts have no password login and act only by token; expired tokens die", async () => {
    const { app, db } = buildTestApp("single");
    await app.ready();
    const accounts = createAccountStore(db);
    const svc = await accounts.create({ email: "ci@example.com", displayName: "CI", service: true });
    expect(svc).toEqual({ id: 1 });
    const { token } = accounts.apiTokens.create(1, { name: "ci", expiresDays: 30 });

    const b = browser(app);
    expect((await b("POST", "/auth/login", { email: "ci@example.com", password: "correct-password" })).statusCode).toBe(401);
    expect((await b("GET", "/token-whoami", undefined, bearer(token))).json()).toMatchObject({ userId: 1 });
    expect((await accounts.list())[0]).toMatchObject({ service: true, login: false });
    expect(await accounts.createService({ email: "CI@example.com", displayName: "Again" })).toEqual({ error: "email-taken" });
    expect(await accounts.createService({ email: "camera@example.com", displayName: "Camera" })).toEqual({ id: 2 });
    expect((await accounts.list()).find((a) => a.id === 2)).toMatchObject({ service: true, login: false });

    await db
      .update(schema.userApiToken)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .run();
    expect((await b("GET", "/token-whoami", undefined, bearer(token))).statusCode).toBe(401);
  });
});

describe("oidc: several providers, RP logout, back-channel refusal", () => {
  const corp = {
    id: "corp",
    label: "Corp SSO",
    issuerUrl: "https://corp.example.com",
    clientId: "corp-client",
    clientSecret: "corp-secret",
    redirectUrl: "http://localhost:3000/auth/oidc/callback",
    endSession: true,
  };
  const google = {
    id: "google",
    issuerUrl: "https://google.example.com",
    clientId: "google-client",
    clientSecret: "google-secret",
    redirectUrl: "http://localhost:3000/auth/oidc/callback",
  };

  function jar(app: ReturnType<typeof buildTestApp>["app"]) {
    const cookies = new Map<string, string>();
    const call = async (method: "GET" | "POST", url: string, payload?: unknown) => {
      const res = await app.inject({ method, url, cookies: Object.fromEntries(cookies), ...(payload === undefined ? {} : { payload: payload as object }) });
      for (const c of res.cookies) c.value ? cookies.set(c.name, c.value) : cookies.delete(c.name);
      return res;
    };
    return Object.assign(call, { cookies });
  }

  it("lists providers and starts the login at the named one", async () => {
    const { app } = buildTestApp("oidc", { oidc: [corp, google] });
    await app.ready();
    expect((await app.inject({ method: "GET", url: "/auth/oidc/providers" })).json()).toEqual({
      providers: [
        { id: "corp", label: "Corp SSO" },
        { id: "google", label: "google" },
      ],
    });
    const b = jar(app);
    expect((await b("GET", "/auth/oidc/login?provider=google")).statusCode).toBe(302);
    expect(vi.mocked(buildAuthorizationRequest).mock.lastCall![1].issuerUrl).toBe("https://google.example.com");
    expect((await b("GET", "/auth/oidc/login?provider=nope")).statusCode).toBe(400);
    // No provider named: the first configured one.
    expect((await b("GET", "/auth/oidc/login")).statusCode).toBe(302);
    expect(vi.mocked(buildAuthorizationRequest).mock.lastCall![1].issuerUrl).toBe("https://corp.example.com");
  });

  it("RP-initiated logout: the logout answer carries the IdP end-session URL built from the login's ID token", async () => {
    const { app } = buildTestApp("oidc", { oidc: [corp, google] });
    await app.ready();
    vi.mocked(handleOidcCallback).mockResolvedValueOnce({
      issuer: "https://corp.example.com",
      subject: "corp-sub-1",
      email: "anna@corp.example",
      emailVerified: true,
      isAuthorized: true,
      raw: { amr: ["mfa"] },
      idToken: "the-id-token",
    } as never);
    const b = jar(app);
    await b("GET", "/auth/oidc/login?provider=corp");
    expect((await b("GET", "/auth/oidc/callback?code=x&state=test-state")).statusCode).toBe(302);
    expect((await b("POST", "/auth/logout")).json()).toEqual({ status: "logged_out", logoutUrl: "https://idp.example.com/session/end?done=1" });
    expect(vi.mocked(buildLogoutUrl).mock.lastCall![1]).toMatchObject({ idToken: "the-id-token" });
  });

  it("back-channel logout refuses a garbage token without ending anything", async () => {
    const { app } = buildTestApp("oidc", { oidc: [corp, google] });
    await app.ready();
    const res = await app.inject({ method: "POST", url: "/auth/oidc/backchannel-logout", payload: { logout_token: "garbage" } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_logout_token" });
    expect((await app.inject({ method: "POST", url: "/auth/oidc/backchannel-logout", payload: {} })).statusCode).toBe(400);
  });

  it("back-channel logout with a sid ends exactly the logins recorded under that issuer + sid", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...(publicKey.export({ format: "jwk" }) as object), kid: "k1", alg: "RS256", use: "sig" };
    vi.mocked(createOidcClient).mockResolvedValueOnce({ serverMetadata: () => ({ jwks_uri: "https://corp.example.com/jwks" }) } as never);
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }));
    try {
      const { app } = buildTestApp("oidc", { oidc: [corp, google] });
      await app.ready();
      const login = async (provider: string, subject: string, email: string) => {
        vi.mocked(handleOidcCallback).mockResolvedValueOnce({
          issuer: provider === "corp" ? "https://corp.example.com" : "https://google.example.com",
          subject,
          email,
          emailVerified: true,
          isAuthorized: true,
          raw: { sid: "shared-sid" },
        } as never);
        const b = jar(app);
        await b("GET", `/auth/oidc/login?provider=${provider}`);
        await b("GET", "/auth/oidc/callback?code=x&state=test-state");
        return b;
      };
      const corpBrowser = await login("corp", "corp-sub-1", "anna@corp.example");
      const googleBrowser = await login("google", "google-sub-1", "bob@google.example");
      expect((await corpBrowser("GET", "/whoami")).statusCode).toBe(200);
      expect((await googleBrowser("GET", "/whoami")).statusCode).toBe(200);

      // A sid-only logout token from corp (no sub): ends corp's login, not google's,
      // even though both recorded the same sid string.
      const now = Math.floor(Date.now() / 1000);
      const enc = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
      const head = `${enc({ alg: "RS256", typ: "JWT", kid: "k1" })}.${enc({
        iss: "https://corp.example.com",
        aud: "corp-client",
        iat: now - 60,
        exp: now + 600,
        sid: "shared-sid",
        events: { "http://schemas.openid.net/event/logout": {} },
      })}`;
      const token = `${head}.${sign("RSA-SHA256", Buffer.from(head), privateKey).toString("base64url")}`;
      expect((await app.inject({ method: "POST", url: "/auth/oidc/backchannel-logout", payload: { logout_token: token } })).statusCode).toBe(200);
      expect((await corpBrowser("GET", "/whoami")).statusCode).toBe(401);
      expect((await googleBrowser("GET", "/whoami")).statusCode).toBe(200);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("security notifications: new device and vault changes", () => {
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it("tells the app about a login from a never-seen device — not a first login, not a known device", async () => {
    const events: unknown[] = [];
    const { app } = buildTestApp("single", { onSecurityEvent: (e) => void events.push(e) });
    await app.ready();
    const login = (ua: string) =>
      app.inject({ method: "POST", url: "/auth/login", headers: { "user-agent": ua }, payload: { email: "me@example.com", password: "correct-password" } });

    expect((await login("browser-a")).statusCode).toBe(200); // first ever login (creates the account)
    await tick();
    expect(events).toEqual([]);
    expect((await login("browser-a")).statusCode).toBe(200); // known device
    await tick();
    expect(events).toEqual([]);
    expect((await login("browser-b")).statusCode).toBe(200); // never-seen device
    await tick();
    expect(events).toEqual([{ userId: 1, kind: "new-device", ip: "127.0.0.1", userAgent: "browser-b" }]);
    expect((await login("browser-b")).statusCode).toBe(200); // now known too
    await tick();
    expect(events).toHaveLength(1);
  });

  it("tells the app when a recovery key is set, the passphrase changes, and a method is removed", async () => {
    const events: unknown[] = [];
    const { app } = buildTestApp("single", {}, { onSecurityEvent: (e) => void events.push(e) });
    await app.ready();
    const jar = new Map<string, string>();
    const call = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) => {
      const res = await app.inject({ method, url, cookies: Object.fromEntries(jar), ...(payload === undefined ? {} : { payload: payload as object }) });
      for (const c of res.cookies) c.value ? jar.set(c.name, c.value) : jar.delete(c.name);
      return res;
    };
    await call("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    await call("POST", "/vault/unlock", { password: "a correct passphrase" });

    expect((await call("POST", "/vault/methods/recovery", { recoveryKey: "Ab3x-K9fZ-Qp7w-Tz1m-Lk5j-Nc8h-Rv2d-Xg4y" })).statusCode).toBe(200);
    await tick();
    expect(events).toEqual([{ userId: 1, kind: "unlock-method-added", method: "recovery" }]);

    expect((await call("PUT", "/vault/methods/password", { newPassword: "another fine passphrase" })).statusCode).toBe(200);
    await tick();
    expect(events).toEqual([
      { userId: 1, kind: "unlock-method-added", method: "recovery" },
      { userId: 1, kind: "passphrase-changed" },
    ]);

    const recovery = (await call("GET", "/vault/methods")).json().methods.find((m: { method: string }) => m.method === "recovery");
    expect(recovery).toBeDefined();
    expect((await call("DELETE", `/vault/methods/${recovery.id}`)).statusCode).toBe(200);
    await tick();
    expect(events).toEqual([
      { userId: 1, kind: "unlock-method-added", method: "recovery" },
      { userId: 1, kind: "passphrase-changed" },
      { userId: 1, kind: "unlock-method-removed", method: "recovery" },
    ]);
  });
});

describe("must-change-password (admin-set temporary passwords)", () => {
  it("forces a change at first login: everything else is 403 until the password is replaced", async () => {
    const { app, db } = buildTestApp("single", { signup: "closed" });
    await app.ready();
    const accounts = createAccountStore(db);
    const created = await accounts.create({ email: "temp@example.com", password: "temporary1", displayName: "Temp" });
    if (!("id" in created)) throw new Error("not created");

    const jar = new Map<string, string>();
    const call = async (method: "GET" | "POST", url: string, payload?: unknown) => {
      const res = await app.inject({ method, url, cookies: Object.fromEntries(jar), ...(payload === undefined ? {} : { payload: payload as object }) });
      for (const c of res.cookies) c.value ? jar.set(c.name, c.value) : jar.delete(c.name);
      return res;
    };

    expect((await call("POST", "/auth/login", { email: "temp@example.com", password: "temporary1" })).statusCode).toBe(200);
    expect((await call("GET", "/auth/status")).json()).toMatchObject({ authenticated: true, mustChangePassword: true });
    const blocked = await call("GET", "/whoami");
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toMatchObject({ code: "password_change_required" });

    expect((await call("POST", "/auth/password", { currentPassword: "temporary1", newPassword: "my-own-password" })).statusCode).toBe(200);
    expect((await call("GET", "/auth/status")).json()).not.toHaveProperty("mustChangePassword");
    expect((await call("GET", "/whoami")).statusCode).toBe(200);

    // And it sticks in the DB: a fresh login is not flagged again.
    const fresh = new Map<string, string>();
    const loginRes = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "temp@example.com", password: "my-own-password" },
    });
    for (const c of loginRes.cookies) if (c.value) fresh.set(c.name, c.value);
    const status = await app.inject({ method: "GET", url: "/auth/status", cookies: Object.fromEntries(fresh) });
    expect(status.json()).not.toHaveProperty("mustChangePassword");
  });

  it("the fence covers factor enrollment and token minting, not just app routes", async () => {
    const webauthn = { rpID: "localhost", rpName: "Test App", origin: "http://localhost:5173" };
    const { app, db } = buildTestApp("single", {
      signup: "closed",
      mfa: { key: randomBytes(32), issuer: "Test App", webauthn },
      emailTokens: { deliver: () => {} },
    });
    await app.ready();
    await createAccountStore(db).create({ email: "temp@example.com", password: "temporary1", displayName: "Temp" });
    const jar = new Map<string, string>();
    const call = async (method: "GET" | "POST", url: string, payload?: unknown) => {
      const res = await app.inject({ method, url, cookies: Object.fromEntries(jar), ...(payload === undefined ? {} : { payload: payload as object }) });
      for (const c of res.cookies) c.value ? jar.set(c.name, c.value) : jar.delete(c.name);
      return res;
    };
    await call("POST", "/auth/login", { email: "temp@example.com", password: "temporary1" });
    expect((await call("POST", "/auth/api-tokens", { name: "x", password: "temporary1" })).json()).toMatchObject({ code: "password_change_required" });
    expect((await call("POST", "/auth/mfa/totp/setup")).statusCode).toBe(403);
    expect((await call("POST", "/auth/email/change/request", { newEmail: "evil@example.com", currentPassword: "temporary1" })).statusCode).toBe(403);
    // Changing the password lifts the fence everywhere at once.
    await call("POST", "/auth/password", { currentPassword: "temporary1", newPassword: "my-own-password" });
    expect((await call("POST", "/auth/api-tokens", { name: "x", password: "my-own-password" })).statusCode).toBe(200);
  });

  it("an invite-accepted password is the person's own: no forced change", async () => {
    const { app, db } = buildTestApp("single", { signup: "closed" });
    await app.ready();
    const invited = await createAccountStore(db).invite({ email: "jana@example.com", displayName: "Jana" });
    if (!("token" in invited)) throw new Error("no invite");
    const res = await app.inject({ method: "POST", url: `/auth/invites/${invited.token}/accept`, payload: { password: "janas-password" } });
    expect(res.json()).toEqual({ status: "logged_in" });
    expect(
      (
        await app.inject({ method: "GET", url: "/auth/status", cookies: Object.fromEntries(res.cookies.filter((c) => c.value).map((c) => [c.name, c.value])) })
      ).json(),
    ).not.toHaveProperty("mustChangePassword");
  });
});

describe("vault rehash-on-unlock and step-up freshness", () => {
  it("upgrades a weak-parameter password slot at unlock, and fences stale credential changes", async () => {
    const { app, db, sessionCache } = buildTestApp("single");
    await app.ready();
    const jar = new Map<string, string>();
    const call = async (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) => {
      const res = await app.inject({ method, url, cookies: Object.fromEntries(jar), ...(payload === undefined ? {} : { payload: payload as object }) });
      for (const c of res.cookies) c.value ? jar.set(c.name, c.value) : jar.delete(c.name);
      return res;
    };
    await call("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });

    // A slot made when parameters were weak (as before a defaults raise).
    const weak = { memoryCost: 1024, timeCost: 1, parallelism: 1, outputLen: 32 };
    const wrapped = await wrapDekForPassword(generateDek(), "a correct passphrase", weak);
    await db.insert(schema.vaultUnlockMethod).values({
      userId: 1,
      method: "password",
      wrappedDek: wrapped.wrappedDek,
      kdfSalt: wrapped.kdfSalt,
      kdfParams: JSON.stringify(weak),
      createdAt: new Date(),
    });

    expect((await call("POST", "/vault/unlock", { password: "a correct passphrase" })).statusCode).toBe(200);
    const [row] = await db.select().from(schema.vaultUnlockMethod).where(eq(schema.vaultUnlockMethod.userId, 1));
    expect(JSON.parse(row!.kdfParams!)).toMatchObject({ memoryCost: 65536, timeCost: 3 });
    // The re-wrapped slot still unwraps with the same passphrase (functional equivalence).
    await call("POST", "/vault/lock");
    expect((await call("POST", "/vault/unlock", { password: "a correct passphrase" })).statusCode).toBe(200);

    // Fresh unlock: credential changes pass the step-up check.
    expect((await call("POST", "/vault/methods/recovery", { recoveryKey: "Ab3x-K9fZ-Qp7w-Tz1m-Lk5j-Nc8h-Rv2d-Xg4y" })).statusCode).toBe(200);
    // Backdate the unlock by an hour: the same change is now fenced.
    const live = sessionCache.unlockedSessions().find((s) => s.userId === 1);
    expect(live).toBeDefined();
    const cached = sessionCacheInternals(sessionCache).getSession(live!.sessionId);
    cached!.unlockedAt = Date.now() - 60 * 60_000;
    const fenced = await call("PUT", "/vault/methods/password", { newPassword: "another fine passphrase" });
    expect(fenced.statusCode).toBe(403);
    expect(fenced.json()).toMatchObject({ code: "step_up_required" });
  });

  it("step-up: a recent MFA login satisfies it, an old one does not, and stepUpMinutes 0 disables it", async () => {
    const jar = new Map<string, string>();
    const makeCall = (app: ReturnType<typeof buildTestApp>["app"]) => async (method: "POST" | "PUT", url: string, payload?: unknown) => {
      const res = await app.inject({ method, url, cookies: Object.fromEntries(jar), ...(payload === undefined ? {} : { payload: payload as object }) });
      for (const c of res.cookies) c.value ? jar.set(c.name, c.value) : jar.delete(c.name);
      return res;
    };

    const { app, db, sessionCache } = buildTestApp("single");
    await app.ready();
    const call = makeCall(app);
    await call("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    await call("POST", "/vault/unlock", { password: "a correct passphrase" });
    // Stamp the second-factor fact a real MFA/passkey login would leave (forge via the app's own encoder).
    const decoded = app.decodeSecureSession(jar.get("session")!)!;
    (decoded as unknown as { set(key: string, value: string): void }).set("authMfa", "1");
    jar.set("session", app.encodeSecureSession(decoded));
    const staleUnlock = () => {
      const live = sessionCache.unlockedSessions().find((s) => s.userId === 1)!;
      sessionCacheInternals(sessionCache).getSession(live.sessionId)!.unlockedAt = Date.now() - 60 * 60_000;
    };
    // Stale unlock, but the login completed MFA moments ago: allowed.
    staleUnlock();
    expect((await call("PUT", "/vault/methods/password", { newPassword: "another fine passphrase" })).statusCode).toBe(200);
    // Age that login past the step-up window: the same MFA fact no longer suffices.
    await db
      .update(schema.userSession)
      .set({ authAt: new Date(Date.now() - 2 * 60 * 60_000) })
      .where(eq(schema.userSession.userId, 1))
      .run();
    staleUnlock();
    const fenced = await call("PUT", "/vault/methods/password", { newPassword: "yet another fine passphrase" });
    expect(fenced.statusCode).toBe(403);
    expect(fenced.json()).toMatchObject({ code: "step_up_required" });

    // stepUpMinutes: 0 is the deliberate escape hatch (single-user deployments).
    jar.clear();
    const lax = buildTestApp("single", {}, { stepUpMinutes: 0 });
    await lax.app.ready();
    const laxCall = makeCall(lax.app);
    await laxCall("POST", "/auth/login", { email: "me@example.com", password: "correct-password" });
    await laxCall("POST", "/vault/unlock", { password: "a correct passphrase" });
    const live = lax.sessionCache.unlockedSessions().find((s) => s.userId === 1)!;
    sessionCacheInternals(lax.sessionCache).getSession(live.sessionId)!.unlockedAt = Date.now() - 60 * 60_000;
    expect((await laxCall("PUT", "/vault/methods/password", { newPassword: "another fine passphrase" })).statusCode).toBe(200);
  });

  it("unlock rotation invalidates the copied pre-unlock cookie everywhere", async () => {
    const { app } = buildTestApp("single");
    await app.ready();
    const loginRes = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "me@example.com", password: "correct-password" } });
    const before = loginRes.cookies.find((c: { name: string }) => c.name === "session")!.value;
    const unlockRes = await app.inject({ method: "POST", url: "/vault/unlock", cookies: { session: before }, payload: { password: "a correct passphrase" } });
    expect(unlockRes.statusCode).toBe(200);
    const after = unlockRes.cookies.find((c: { name: string }) => c.name === "session")!.value;
    expect(after).not.toBe(before);
    // The copied cookie is dead at the login gate and the vault gate alike…
    expect((await app.inject({ method: "GET", url: "/whoami", cookies: { session: before } })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/vault/status", cookies: { session: before } })).statusCode).toBe(401);
    // …while the rotated one carries the unlocked vault.
    expect((await app.inject({ method: "GET", url: "/whoami", cookies: { session: after } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/vault/status", cookies: { session: after } })).json()).toMatchObject({ unlocked: true });
  });
});

describe("production posture", () => {
  it("refuses auth mode none in production unless the deployment acknowledges it's private", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      const db = createTestDb();
      const postLoginRedirectUrl = "https://app.example";
      expect(() => createAuthRoutes({ db, postLoginRedirectUrl, mode: "none", signup: "closed" })).toThrow(/mode 'none'.*allowNoLogin/);
      expect(() => createAuthRoutes({ db, postLoginRedirectUrl, mode: "none", signup: "closed", allowNoLogin: true })).not.toThrow();
      // The acknowledgement is for none mode only: open signup still needs its own.
      expect(() => createAuthRoutes({ db, postLoginRedirectUrl, mode: "none", allowNoLogin: true })).toThrow(/signup must be 'closed'/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
