import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { and, eq } from "drizzle-orm";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { createDbAttemptLimiter, ipBucket } from "../attemptLimiter.js";
import { passwordPolicyProblem, type PasswordPolicy } from "../auth/passwordPolicy.js";
import {
  createPasskeyAuthenticationChallenge,
  createPasskeyRegistrationChallenge,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
  type WebauthnConfig,
} from "../crypto/webauthn.js";
import { decryptField, encryptField } from "../crypto/aes.js";
import {
  createPasswordUnlockMethod,
  unlockWithPasskey,
  unlockWithPassword,
  unlockWithRecovery,
  wrapDekForPasskey,
  wrapDekForPassword,
  wrapDekForRecovery,
} from "../crypto/vault.js";
import { DEFAULT_PASSWORD_KDF_PARAMS, type KdfParams } from "../crypto/kek.js";
import type { AuthMode } from "../auth/mode.js";
import { user, vaultUnlockMethod } from "../schema.js";
import { ensureSessionId, typedSession } from "../session.js";
import { randomUUID } from "node:crypto";
import { createSessionStore } from "../sessions.js";
import { sessionCacheInternals, type SessionCache } from "../sessionCache.js";
import { authFactsOf, passwordChangeRequired, revokeSession, sessionStatus, type SelfServiceAction, type SelfServiceAuthorizer } from "../accountStatus.js";
import { auditor, securityNotifier, type AuditHandler, type AuthAuditEvent, type SecurityEventHandler } from "../securityEvents.js";
import { routeErrorHandler } from "./errors.js";
import { crossSiteGuard } from "../requireAuth.js";

const unlockBodySchema = z.object({ password: z.string().min(1).max(1024) });
const registerPasskeyBodySchema = z.object({
  response: z.custom<RegistrationResponseJSON>(),
  prfOutput: z.string().min(1).max(64), // base64url, 32 bytes
  label: z.string().min(1).max(60),
});
const authVerifyPasskeyBodySchema = z.object({
  response: z.custom<AuthenticationResponseJSON>(),
  prfOutput: z.string().min(1).max(64), // base64url, 32 bytes
});
const recoveryKeyBodySchema = z.object({ recoveryKey: z.string().min(1).max(128) });
const changePasswordBodySchema = z.object({ newPassword: z.string().min(1).max(1024) });

/** The frontend displays the key chunked with dashes for readability - cosmetic only, stripped before decoding. */
/**
 * A recovery key is exactly 24 random bytes, base64url (dashes/whitespace are
 * just grouping for readability). Strict on purpose: Node's base64url decoder
 * is lenient — it silently drops invalid characters, so "a" or "!!!!" would
 * decode to zero bytes and wrap the DEK under a KEK anyone can recompute
 * (HKDF of the empty string), no brute force needed. Throws on anything else.
 */
function decodeRecoveryKey(value: string): Buffer {
  const cleaned = value.replace(/[\s-]/g, "");
  if (!/^[A-Za-z0-9_-]+$/.test(cleaned)) throw new Error("malformed recovery key");
  const decoded = Buffer.from(cleaned, "base64url");
  if (decoded.length !== 24) throw new Error("malformed recovery key");
  return decoded;
}

/** A WebAuthn PRF output is exactly 32 bytes, base64url — same lenient-decoder hazard as above. */
function decodePrfOutput(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("malformed PRF output");
  const decoded = Buffer.from(value, "base64url");
  if (decoded.length !== 32) throw new Error("malformed PRF output");
  return decoded;
}

export interface VaultRoutesConfig {
  db: BetterSQLite3Database<any>;
  mode: AuthMode;
  webauthn: WebauthnConfig;
  /** `mode: "none"` has no real identity system - this is the one implicit user's placeholder, not meant to be shown anywhere. */
  noneMode: { placeholderEmail: string; placeholderDisplayName: string };
  sessionCache: SessionCache;
  /** May refuse self-service actions (passkeys, recovery key, passphrase change) with a 403. Default: allowed. */
  authorize?: SelfServiceAuthorizer;
  /** The passphrase policy when one is set (first unlock, change): minimum length and breached check, as for login passwords. */
  passwordPolicy?: PasswordPolicy;
  /** The web app's origins: cross-site state-changing requests are refused (see `crossSiteGuard`); as on the auth routes. */
  webOrigins?: readonly string[];
  /**
   * Step-up window (minutes) for credential changes (register passkey, set recovery
   * key, change passphrase, remove method): the unlock must be this fresh, or the
   * login must carry a completed second factor — a long-unlocked stolen cookie
   * can't persist itself. Default 15; 0 disables (deliberate weakening for
   * single-user deployments that accept that risk).
   */
  stepUpMinutes?: number;
  /** Unlocks (and failed ones), passphrase changes, unlock methods added or removed: for an audit trail. */
  onAudit?: AuditHandler;
  /** An unlock method was added/removed or the passphrase changed, for the app to tell the person about (see securityEvents.ts). */
  onSecurityEvent?: SecurityEventHandler;
}

interface UnlockedVault {
  userId: number;
  dek: Buffer;
}

/**
 * Unlock (deriving the DEK) and managing unlock methods - independent of
 * `mode`, but *which* user's vault gets unlocked does depend on it:
 * `none` always means the one implicit user; `single`/`oidc` mean
 * whoever just logged in via routes/auth.ts (requireAuth.ts already
 * guarantees `authUserId` is set by the time these handlers run, in those
 * modes).
 */
export function createVaultRoutes(config: VaultRoutesConfig) {
  const { db, mode, webauthn, noneMode, sessionCache } = config;
  const { cacheSession, getSession, peekSession } = sessionCacheInternals(sessionCache);
  const userSessions = createSessionStore(db);
  let logError: (error: unknown) => void = (error) => console.error("vault-service: onAudit failed", error);
  const record = auditor(config.onAudit, (error) => logError(error));
  const notify = securityNotifier(config.onSecurityEvent, (error) => logError(error));
  const audit = (request: FastifyRequest, action: AuthAuditEvent["action"], outcome: AuthAuditEvent["outcome"], userId: number | undefined, detail?: string) =>
    record({ action, outcome, ip: request.ip, ...(userId !== undefined ? { userId } : {}), ...(detail ? { detail } : {}) });

  /**
   * Vault passkey challenges (registration and unlock), mirroring the login
   * flow's discipline: stamped when issued, live five minutes, and consumed
   * by the first verification attempt — success or failure — so a captured
   * assertion can't be replayed for the session's lifetime.
   */
  const PASSKEY_CHALLENGE_MS = 5 * 60_000;
  const stampPasskeyChallenge = (typed: ReturnType<typeof typedSession>, challenge: string) => {
    typed.set("passkeyChallenge", challenge);
    typed.set("passkeyChallengeAt", String(Date.now()));
  };
  const takePasskeyChallenge = (typed: ReturnType<typeof typedSession>): string | undefined => {
    const challenge = typed.get("passkeyChallenge");
    const issuedAt = Number(typed.get("passkeyChallengeAt") ?? 0);
    typed.set("passkeyChallenge", "");
    typed.set("passkeyChallengeAt", "");
    return challenge && Date.now() - issuedAt <= PASSKEY_CHALLENGE_MS ? challenge : undefined;
  };

  /** Caches the session the same way for every unlock path (password, passkey, bootstrap). */
  function startSession(request: FastifyRequest, unlocked: UnlockedVault, how: "passphrase" | "recovery" | "passkey"): void {
    audit(request, "vault.unlock", "ok", unlocked.userId, how);
    // Rotate the session id at the locked→unlocked transition: a cookie copied
    // while locked must not become vault-capable when the victim unlocks. Other
    // tabs holding the old id keep their login but see a locked vault until they
    // unlock again under the new id; jobs keyed to the old id re-prepare then.
    const typed = typedSession(request);
    const oldId = typed.get("id");
    const newId = randomUUID();
    if (oldId) {
      sessionCache.dropSession(oldId);
      const rotated = userSessions.rotateId(oldId, newId);
      // The old id stops counting as a login too (a copied pre-unlock cookie
      // would otherwise pass the stateless fallback in sessionStatus).
      revokeSession(db, oldId);
      if (!rotated && mode !== "none" && typed.get("authUserId") === String(unlocked.userId)) {
        // No row to move (legacy cookie, row pruned): record this login under
        // the new id, keeping its original auth time for step-up facts.
        const loginAt = Number(typed.get("loginAt") ?? 0);
        userSessions.create({
          sessionId: newId,
          userId: unlocked.userId,
          ip: request.ip,
          userAgent: request.headers["user-agent"] ?? null,
          ...(loginAt ? { authAt: new Date(loginAt) } : {}),
        });
      }
    }
    typed.set("id", newId);
    cacheSession(newId, unlocked.userId, unlocked.dek);
  }

  const STEP_UP_ACTIONS: ReadonlySet<SelfServiceAction> = new Set([
    "vault:registerPasskey",
    "vault:setRecoveryKey",
    "vault:changePassphrase",
    "vault:removeMethod",
  ]);

  /** Replies 403 and returns false when the app's authorizer refuses `action` for this unlocked session. */
  async function allowed(session: { userId: number; unlockedAt?: number }, request: FastifyRequest, reply: FastifyReply, action: SelfServiceAction) {
    const stepUpMinutes = config.stepUpMinutes ?? 15;
    if (stepUpMinutes > 0 && STEP_UP_ACTIONS.has(action)) {
      const facts = authFactsOf(config.db, typedSession(request));
      const freshUnlock = session.unlockedAt !== undefined && Date.now() - session.unlockedAt <= stepUpMinutes * 60_000;
      // The MFA leg is time-boxed too: it proves this *login* recently completed
      // a second factor, not one completed days ago (authMfa has no stamp of its
      // own, so the login's authenticatedAt is the bound).
      const freshMfa = facts?.mfa === true && facts.authenticatedAt !== undefined && Date.now() - facts.authenticatedAt <= stepUpMinutes * 60_000;
      if (!freshUnlock && !freshMfa) {
        reply.code(403).send({ error: "fresh authentication required", code: "step_up_required" });
        return false;
      }
    }
    if (!config.authorize) return true;
    const ok = await config.authorize(
      { userId: session.userId, sessionId: typedSession(request).get("id") ?? "", auth: authFactsOf(config.db, typedSession(request)) },
      action,
    );
    if (!ok) reply.code(403).send({ error: `not allowed: ${action}` });
    return ok;
  }

  /**
   * The login behind this request must still be live (not disabled, revoked, or
   * ended by "log out everywhere") — checked inside the factory, not only by an
   * optionally-mounted requireAuth hook. `none` mode has no login to check.
   */
  function sessionLive(request: FastifyRequest): boolean {
    if (mode === "none") return true;
    const session = typedSession(request);
    // Not only requireAuth's hook may be mounted in front of these routes:
    // a login on an admin-set temporary password must change it before the
    // vault opens to it at all (the change screen needs no vault).
    if (passwordChangeRequired(session)) return false;
    return session.get("authUserId") === undefined || sessionStatus(config.db, session) === "ok";
  }

  /** The vault must already be unlocked to register a passkey - it wraps *this session's* DEK. */
  function getSessionOrReject(request: FastifyRequest, reply: FastifyReply) {
    const sessionId = typedSession(request).get("id");
    const session = sessionId !== undefined ? getSession(sessionId) : undefined;
    if (!session || !sessionLive(request)) {
      reply.code(404).send({ error: "vault locked" });
      return undefined;
    }
    return session;
  }

  /** `none` mode's one implicit user; `single`/`oidc` already resolved their user at login. */
  async function resolveUserIdForStatus(request: FastifyRequest): Promise<number | undefined> {
    if (mode === "none") {
      const [existingUser] = await db.select().from(user).where(eq(user.email, noneMode.placeholderEmail));
      return existingUser?.id;
    }
    const authUserId = typedSession(request).get("authUserId");
    return authUserId !== undefined && sessionLive(request) ? Number(authUserId) : undefined;
  }

  /**
   * Same as resolveUserIdForStatus, except `none` mode also creates the
   * implicit user here if this is the very first unlock ever - unlock is
   * the only place `none` mode can create it, since there's no login step
   * to do it earlier.
   */
  async function resolveOrCreateUserIdForUnlock(request: FastifyRequest): Promise<number> {
    if (mode === "none") {
      const [existingUser] = await db.select().from(user).where(eq(user.email, noneMode.placeholderEmail));
      if (existingUser) return existingUser.id;

      const [createdUser] = await db
        .insert(user)
        .values({ displayName: noneMode.placeholderDisplayName, email: noneMode.placeholderEmail, createdAt: new Date() })
        .returning();
      if (!createdUser) throw new Error("user insert returned no row");
      return createdUser.id;
    }

    const authUserId = typedSession(request).get("authUserId");
    if (authUserId === undefined) {
      // requireAuth already guarantees this in single/oidc mode - a missing
      // value here would mean the hook isn't actually wired in front of this
      // route, which is a programming error, not a client error.
      throw new Error("vault unlock reached without an authenticated session");
    }
    return Number(authUserId);
  }

  async function hasPasswordVaultMethod(userId: number): Promise<boolean> {
    const [methodRow] = await db
      .select({ id: vaultUnlockMethod.id })
      .from(vaultUnlockMethod)
      .where(and(eq(vaultUnlockMethod.userId, userId), eq(vaultUnlockMethod.method, "password")));
    return methodRow !== undefined;
  }

  async function getPasskeyMethods(userId: number) {
    return db
      .select()
      .from(vaultUnlockMethod)
      .where(and(eq(vaultUnlockMethod.userId, userId), eq(vaultUnlockMethod.method, "passkey")));
  }

  async function hasRecoveryKeyMethod(userId: number): Promise<boolean> {
    const [methodRow] = await db
      .select({ id: vaultUnlockMethod.id })
      .from(vaultUnlockMethod)
      .where(and(eq(vaultUnlockMethod.userId, userId), eq(vaultUnlockMethod.method, "recovery")));
    return methodRow !== undefined;
  }

  /**
   * First unlock for this user: creates their password unlock method. Null when
   * the login ended during the (slow) wrap, or a concurrent first unlock won the
   * partial unique index — the losing DEK must never be cached or returned.
   */
  async function bootstrapFirstVaultForUser(userId: number, password: string, request: FastifyRequest): Promise<UnlockedVault | null> {
    const { dek, method } = await createPasswordUnlockMethod(password);
    if (!sessionLive(request)) return null;

    try {
      await db.insert(vaultUnlockMethod).values({
        userId,
        method: "password",
        wrappedDek: method.wrappedDek,
        kdfSalt: method.kdfSalt,
        kdfParams: JSON.stringify(method.kdfParams),
        createdAt: new Date(),
      });
    } catch {
      return null;
    }

    return { userId, dek };
  }

  /** Every later unlock: verify the password against the stored method, or bootstrap if there isn't one yet. */
  async function unlockOrBootstrapVault(userId: number, password: string, request: FastifyRequest, reply: FastifyReply): Promise<UnlockedVault | undefined> {
    const [methodRow] = await db
      .select()
      .from(vaultUnlockMethod)
      .where(and(eq(vaultUnlockMethod.userId, userId), eq(vaultUnlockMethod.method, "password")));

    if (!methodRow) {
      const problem = await passwordPolicyProblem(password, config.passwordPolicy, "passphrase");
      if (problem) {
        reply.code(400).send({ error: problem });
        return undefined;
      }
      const bootstrapped = await bootstrapFirstVaultForUser(userId, password, request);
      if (!bootstrapped) {
        reply.code(401).send({ error: sessionLive(request) ? "couldn't unlock - try again" : "session ended" });
        return undefined;
      }
      return bootstrapped;
    }

    if (!methodRow.kdfSalt || !methodRow.kdfParams) {
      reply.code(500).send({ error: "no password unlock method found" });
      return undefined;
    }

    try {
      const storedParams = JSON.parse(methodRow.kdfParams) as KdfParams;
      const dek = await unlockWithPassword(password, {
        wrappedDek: methodRow.wrappedDek,
        kdfSalt: methodRow.kdfSalt,
        kdfParams: storedParams,
      });
      // Rehash-on-unlock: the password just proved itself, so a slot made below
      // today's parameters is re-wrapped at full strength right now.
      if (
        storedParams.memoryCost < DEFAULT_PASSWORD_KDF_PARAMS.memoryCost ||
        storedParams.timeCost < DEFAULT_PASSWORD_KDF_PARAMS.timeCost ||
        storedParams.parallelism < DEFAULT_PASSWORD_KDF_PARAMS.parallelism
      ) {
        const upgraded = await wrapDekForPassword(dek, password);
        await db
          .update(vaultUnlockMethod)
          .set({ wrappedDek: upgraded.wrappedDek, kdfSalt: upgraded.kdfSalt, kdfParams: JSON.stringify(upgraded.kdfParams) })
          .where(eq(vaultUnlockMethod.id, methodRow.id));
      }
      return { userId, dek };
    } catch {
      audit(request, "vault.unlock", "failed", userId, "passphrase");
      reply.code(401).send({ error: "wrong password" });
      return undefined;
    }
  }

  // Wrong passphrases and recovery keys per account: 10 in 15 minutes, then a 429.
  const unlockFailures = createDbAttemptLimiter(db, "vault-unlock", { max: 10, windowMs: 15 * 60_000 });
  const tooManyUnlocks = (request: FastifyRequest, userId: number, reply: FastifyReply) => {
    const wait = unlockFailures.blockedFor(String(userId));
    if (wait > 0) {
      audit(request, "vault.unlock", "blocked", userId);
      reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
    }
    return wait > 0;
  };

  return async function vaultRoutes(app: FastifyInstance) {
    app.setErrorHandler(routeErrorHandler);
    if (config.webOrigins) app.addHook("onRequest", crossSiteGuard(config.webOrigins));
    logError = (error) => app.log.error({ err: error }, "vault-service: onAudit failed");

    app.get("/status", async (request) => {
      // `none` mode has no login to set the id, and the live socket needs
      // one before unlock; the app checks status first, so set it here.
      const sessionId = ensureSessionId(typedSession(request));
      const unlocked = peekSession(sessionId) !== undefined;

      const userId = await resolveUserIdForStatus(request);
      const hasVault = userId !== undefined && (await hasPasswordVaultMethod(userId));
      const hasPasskey = userId !== undefined && (await getPasskeyMethods(userId)).length > 0;
      const hasRecoveryKey = userId !== undefined && (await hasRecoveryKeyMethod(userId));

      return { unlocked, hasVault, hasPasskey, hasRecoveryKey };
    });

    app.post("/unlock", async (request, reply) => {
      const { password } = unlockBodySchema.parse(request.body);
      const userId = await resolveOrCreateUserIdForUnlock(request);
      if (!sessionLive(request)) return reply.code(403).send({ error: "session ended - log in again" });
      if (tooManyUnlocks(request, userId, reply)) return;
      // Reserve before the expensive derivation (cleared on success below): counting
      // only failures afterwards lets a parallel burst pass the check first.
      unlockFailures.fail(String(userId));

      const unlocked = await unlockOrBootstrapVault(userId, password, request, reply);
      if (unlocked === undefined) return; // reply already sent (wrong password / no method)

      unlockFailures.clear(String(userId));
      startSession(request, unlocked, "passphrase");
      return { status: "unlocked" };
    });

    // Drops this session's DEK but keeps the login, so the next visit only
    // asks for an unlock method. Logout is the heavier step: it also clears
    // the login.
    app.post("/lock", async (request) => {
      const sessionId = typedSession(request).get("id");
      if (sessionId !== undefined) {
        audit(request, "vault.lock", "ok", getSession(sessionId)?.userId);
        sessionCache.dropSession(sessionId);
      }
      return { status: "locked" };
    });

    app.post("/unlock-with-recovery", async (request, reply) => {
      const { recoveryKey } = recoveryKeyBodySchema.parse(request.body);
      const userId = await resolveOrCreateUserIdForUnlock(request);
      if (!sessionLive(request)) return reply.code(403).send({ error: "session ended - log in again" });
      if (tooManyUnlocks(request, userId, reply)) return;

      const [methodRow] = await db
        .select()
        .from(vaultUnlockMethod)
        .where(and(eq(vaultUnlockMethod.userId, userId), eq(vaultUnlockMethod.method, "recovery")));
      if (!methodRow) {
        reply.code(404).send({ error: "no recovery key registered" });
        return;
      }
      // Reserve after the (cheap) method lookup, before the derivation: a 404
      // above must not burn the account's unlock budget needlessly.
      unlockFailures.fail(String(userId));

      let dek: Buffer;
      try {
        dek = unlockWithRecovery(decodeRecoveryKey(recoveryKey), methodRow.wrappedDek);
      } catch {
        audit(request, "vault.unlock", "failed", userId, "recovery");
        reply.code(401).send({ error: "wrong recovery key" });
        return;
      }

      unlockFailures.clear(String(userId));
      startSession(request, { userId, dek }, "recovery");
      return { status: "unlocked" };
    });

    app.get("/methods", async (request) => {
      const userId = await resolveUserIdForStatus(request);
      if (userId === undefined) return { methods: [] };

      // Labels are encrypted - only decodable while the vault happens to be
      // unlocked this session. Still worth listing the rows while locked,
      // just without a human-readable label.
      const sessionId = typedSession(request).get("id");
      const dek = sessionId !== undefined ? getSession(sessionId)?.dek : undefined;

      const rows = await db.select().from(vaultUnlockMethod).where(eq(vaultUnlockMethod.userId, userId));
      return {
        methods: rows.map((row) => ({
          id: row.id,
          method: row.method,
          label: row.label && dek ? decryptField(dek, row.label).toString("utf8") : null,
          createdAt: row.createdAt,
          lastUsedAt: row.lastUsedAt,
        })),
      };
    });

    app.post("/methods/passkey/register-options", async (request, reply) => {
      const session = getSessionOrReject(request, reply);
      if (!session) return;
      if (!(await allowed(session, request, reply, "vault:registerPasskey"))) return;

      const existing = await getPasskeyMethods(session.userId);
      const [userRow] = await db.select().from(user).where(eq(user.id, session.userId));
      if (!userRow) throw new Error("session userId does not match any user row");

      const challenge = await createPasskeyRegistrationChallenge(
        webauthn,
        { id: userRow.id, email: userRow.email },
        existing.flatMap((m) => (m.credentialId ? [m.credentialId] : [])),
      );

      const typed = typedSession(request);
      stampPasskeyChallenge(typed, challenge.challenge);
      typed.set("passkeyPrfSalt", challenge.prfSalt);

      return { options: challenge.options, prfSalt: challenge.prfSalt };
    });

    app.post("/methods/passkey", async (request, reply) => {
      const session = getSessionOrReject(request, reply);
      if (!session) return;
      if (!(await allowed(session, request, reply, "vault:registerPasskey"))) return;

      const { response, prfOutput, label } = registerPasskeyBodySchema.parse(request.body);
      const typed = typedSession(request);
      const expectedChallenge = takePasskeyChallenge(typed);
      const prfSalt = typed.get("passkeyPrfSalt");
      if (!expectedChallenge || !prfSalt) {
        reply.code(400).send({ error: "no pending passkey registration for this session" });
        return;
      }

      let verified: Awaited<ReturnType<typeof verifyPasskeyRegistration>>;
      try {
        verified = await verifyPasskeyRegistration(webauthn, response, expectedChallenge);
      } catch {
        reply.code(400).send({ error: "that passkey response isn't valid - try registering again" });
        return;
      }
      let prfBytes: Buffer;
      try {
        prfBytes = decodePrfOutput(prfOutput);
      } catch {
        reply.code(400).send({ error: "that passkey output isn't valid - try registering again" });
        return;
      }
      const wrappedDek = wrapDekForPasskey(session.dek, prfBytes);

      // One credential id, one owner (the unique index backs this; say it cleanly):
      // duplicates would make discoverable-login ownership ambiguous.
      const [duplicate] = await db
        .select({ id: vaultUnlockMethod.id })
        .from(vaultUnlockMethod)
        .where(eq(vaultUnlockMethod.credentialId, verified.credentialId));
      if (duplicate) {
        reply.code(409).send({ error: "that passkey is already registered" });
        return;
      }

      await db.insert(vaultUnlockMethod).values({
        userId: session.userId,
        method: "passkey",
        label: encryptField(session.dek, Buffer.from(label, "utf8")),
        wrappedDek,
        credentialId: verified.credentialId,
        publicKey: verified.publicKey,
        counter: verified.counter,
        prfSalt: Buffer.from(prfSalt, "base64url"),
        createdAt: new Date(),
      });

      typed.set("passkeyChallenge", "");
      typed.set("passkeyPrfSalt", "");
      audit(request, "vault.method-added", "ok", session.userId, "passkey");
      notify({ userId: session.userId, kind: "unlock-method-added", method: "passkey" });
      return { status: "registered" };
    });

    app.get("/methods/passkey/auth-options", async (request, reply) => {
      const userId = await resolveUserIdForStatus(request);
      const passkeys = userId !== undefined ? await getPasskeyMethods(userId) : [];
      if (passkeys.length === 0) {
        reply.code(404).send({ error: "no passkeys registered" });
        return;
      }

      const challenge = await createPasskeyAuthenticationChallenge(
        webauthn,
        passkeys.flatMap((m) => (m.credentialId && m.prfSalt ? [{ credentialId: m.credentialId, prfSalt: m.prfSalt }] : [])),
      );

      stampPasskeyChallenge(typedSession(request), challenge.challenge);
      return { options: challenge.options, prfSaltByCredentialId: challenge.prfSaltByCredentialId };
    });

    app.post("/methods/passkey/auth-verify", async (request, reply) => {
      const { response, prfOutput } = authVerifyPasskeyBodySchema.parse(request.body);
      const typed = typedSession(request);
      const expectedChallenge = takePasskeyChallenge(typed);
      if (!expectedChallenge) {
        reply.code(400).send({ error: "no pending passkey login for this session" });
        return;
      }
      // Every failed attempt counts against the same unlock limiter as passphrase guesses.
      // After the reserve point below, failures pass alreadyCounted so they audit without double-counting.
      const failPasskeyUnlock = (userId: number | undefined, alreadyCounted = false) => {
        if (!alreadyCounted) unlockFailures.fail(userId !== undefined ? String(userId) : ipBucket(request.ip));
        audit(request, "vault.unlock", "failed", userId, "passkey");
      };

      const credentialId = (response as { id?: string } | null)?.id;
      const [methodRow] = credentialId
        ? await db
            .select()
            .from(vaultUnlockMethod)
            .where(and(eq(vaultUnlockMethod.credentialId, credentialId), eq(vaultUnlockMethod.method, "passkey")))
        : [];

      if (!methodRow?.publicKey) {
        failPasskeyUnlock(await resolveUserIdForStatus(request));
        reply.code(401).send({ error: "unknown passkey" });
        return;
      }
      // Looked up by credential id alone, so without this a logged-in user
      // could unlock someone else's vault into their own session.
      const expectedUserId = await resolveUserIdForStatus(request);
      if (expectedUserId !== undefined && methodRow.userId !== expectedUserId) {
        failPasskeyUnlock(expectedUserId);
        reply.code(401).send({ error: "unknown passkey" });
        return;
      }
      if (tooManyUnlocks(request, methodRow.userId, reply)) return;
      unlockFailures.fail(String(methodRow.userId));
      const storedCounter = methodRow.counter ?? 0;

      let verified: { newCounter: number };
      try {
        verified = await verifyPasskeyAuthentication(webauthn, response, expectedChallenge, {
          id: methodRow.credentialId!,
          publicKey: new Uint8Array(methodRow.publicKey),
          counter: storedCounter,
        });
      } catch {
        failPasskeyUnlock(methodRow.userId, true);
        reply.code(401).send({ error: "passkey verification failed" });
        return;
      }

      // A counter that didn't increase means a cloned authenticator -
      // except the (0, 0) steady state, which is normal for synced/
      // multi-device passkeys that never track a counter at all. A
      // *drop* to 0 from a previously nonzero value is still suspicious,
      // not exempted - that's a real authenticator's counter going
      // backwards.
      const isCounterlessAuthenticator = storedCounter === 0 && verified.newCounter === 0;
      if (!isCounterlessAuthenticator && verified.newCounter <= storedCounter) {
        failPasskeyUnlock(methodRow.userId, true);
        reply.code(401).send({ error: "passkey counter did not increase - possible cloned authenticator" });
        return;
      }

      let dek: Buffer;
      try {
        dek = unlockWithPasskey(decodePrfOutput(prfOutput), methodRow.wrappedDek);
      } catch {
        failPasskeyUnlock(methodRow.userId, true);
        reply.code(401).send({ error: "wrong passkey" });
        return;
      }

      // Claim the counter atomically before starting the session: a racing clone loses here.
      const claimed = db
        .update(vaultUnlockMethod)
        .set({ counter: verified.newCounter, lastUsedAt: new Date() })
        .where(and(eq(vaultUnlockMethod.id, methodRow.id), eq(vaultUnlockMethod.counter, storedCounter)))
        .returning({ id: vaultUnlockMethod.id })
        .all();
      if (claimed.length === 0) {
        failPasskeyUnlock(methodRow.userId, true);
        reply.code(401).send({ error: "passkey counter did not increase - possible cloned authenticator" });
        return;
      }

      unlockFailures.clear(String(methodRow.userId));
      startSession(request, { userId: methodRow.userId, dek }, "passkey");
      return { status: "unlocked" };
    });

    app.post("/methods/recovery", async (request, reply) => {
      const session = getSessionOrReject(request, reply);
      if (!session) return;
      if (!(await allowed(session, request, reply, "vault:setRecoveryKey"))) return;

      const { recoveryKey } = recoveryKeyBodySchema.parse(request.body);
      let wrappedDek: Buffer;
      try {
        wrappedDek = wrapDekForRecovery(session.dek, decodeRecoveryKey(recoveryKey));
      } catch {
        reply.code(400).send({ error: "that recovery key isn't valid - generate a new one and try again" });
        return;
      }

      // Only one recovery key per user by convention - generating a new
      // one replaces any existing row rather than accumulating.
      await db.delete(vaultUnlockMethod).where(and(eq(vaultUnlockMethod.userId, session.userId), eq(vaultUnlockMethod.method, "recovery")));

      await db.insert(vaultUnlockMethod).values({
        userId: session.userId,
        method: "recovery",
        label: encryptField(session.dek, Buffer.from("Recovery key", "utf8")),
        wrappedDek,
        createdAt: new Date(),
      });

      audit(request, "vault.method-added", "ok", session.userId, "recovery key");
      notify({ userId: session.userId, kind: "unlock-method-added", method: "recovery" });
      return { status: "registered" };
    });

    // Re-wraps this session's DEK under a new password, so the data isn't
    // touched. Doesn't ask for the old password: after a recovery-key unlock
    // the user doesn't know it, and an unlocked session can already read
    // everything the password protects.
    app.put("/methods/password", async (request, reply) => {
      const session = getSessionOrReject(request, reply);
      if (!session) return;
      if (!(await allowed(session, request, reply, "vault:changePassphrase"))) return;

      const { newPassword } = changePasswordBodySchema.parse(request.body);
      const problem = await passwordPolicyProblem(newPassword, config.passwordPolicy, "passphrase");
      if (problem) {
        reply.code(400).send({ error: problem });
        return;
      }
      const method = await wrapDekForPassword(session.dek, newPassword);
      const updated = await db
        .update(vaultUnlockMethod)
        .set({ wrappedDek: method.wrappedDek, kdfSalt: method.kdfSalt, kdfParams: JSON.stringify(method.kdfParams) })
        .where(and(eq(vaultUnlockMethod.userId, session.userId), eq(vaultUnlockMethod.method, "password")))
        .returning({ id: vaultUnlockMethod.id });
      if (updated.length === 0) {
        reply.code(500).send({ error: "no password unlock method found" });
        return;
      }
      audit(request, "vault.passphrase-change", "ok", session.userId);
      notify({ userId: session.userId, kind: "passphrase-changed" });
      return { status: "changed" };
    });

    // Needs an unlocked vault, not just a login: otherwise a stolen cookie,
    // which can't read anything, could still delete the recovery key.
    app.delete("/methods/:id", async (request, reply) => {
      const session = getSessionOrReject(request, reply);
      if (!session) return;
      if (!(await allowed(session, request, reply, "vault:removeMethod"))) return;
      const userId = session.userId;
      const { id } = z.object({ id: z.coerce.number().int() }).parse(request.params);

      const [methodRow] = await db.select().from(vaultUnlockMethod).where(eq(vaultUnlockMethod.id, id));
      if (!methodRow || methodRow.userId !== userId) {
        reply.code(404).send({ error: "not found" });
        return;
      }

      // The password method is the required baseline - there's always
      // exactly one, never zero.
      if (methodRow.method === "password") {
        reply.code(400).send({ error: "the password unlock method can't be removed" });
        return;
      }

      await db.delete(vaultUnlockMethod).where(eq(vaultUnlockMethod.id, id));
      audit(request, "vault.method-removed", "ok", userId, methodRow.method);
      notify({ userId, kind: "unlock-method-removed", method: methodRow.method as "passkey" | "recovery" | "password" });
      return { status: "revoked" };
    });
  };
}
