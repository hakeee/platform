import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { and, eq } from "drizzle-orm";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { generateAuthenticationOptions, generateRegistrationOptions } from "@simplewebauthn/server";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { createDbAttemptLimiter, type AttemptLimiter } from "../attemptLimiter.js";
import { passwordChangeRequired, sessionStatus } from "../accountStatus.js";
import type { DeviceCookies } from "../auth/device.js";
import { createMfaStore, type MfaStore } from "../auth/mfa.js";
import { verifyPasswordHash } from "../auth/password.js";
import { generateTotpSecret, totpUri, verifyTotp, base32Decode } from "../auth/totp.js";
import { verifyPasskeyAuthentication, verifyPasskeyRegistration, type WebauthnConfig } from "../crypto/webauthn.js";
import { user, userIdentity } from "../schema.js";
import type { AuthAuditEvent, SecurityEvent } from "../securityEvents.js";
import { typedSession, unsetSessionKeys, type TypedSession } from "../session.js";

export interface MfaConfig {
  /**
   * 32 bytes (`openssl rand -hex 32`): encrypts TOTP secrets and keys recovery code hashes at rest.
   * Losing it means everyone sets up their authenticator again.
   */
  key: Buffer;
  /**
   * Key rotation: previous MFA keys, still accepted for decrypting TOTP
   * secrets (re-encrypted under `key` at their next successful verification)
   * and verifying recovery codes made under them. Drop a key from this list
   * once its secrets/codes have all rotated or been replaced.
   */
  previousKeys?: readonly Buffer[];
  /** The name authenticator apps show next to the account. */
  issuer: string;
  /** For login passkeys (no PRF needed, unlike vault passkeys). Usually the same as the vault routes'. */
  webauthn: WebauthnConfig;
  /**
   * Whether this person must have a second factor. Default: nobody must,
   * but anyone who set one up is always asked for it. When it says yes and
   * they have none yet, the login stops at setting one up.
   */
  required?: (userId: number) => boolean | Promise<boolean>;
  /**
   * Conditional/risk-based requirement, consulted at each password login in
   * addition to `required`: e.g. "a second factor is required from devices
   * we've never seen" (`!ctx.seenBefore && ctx.previousLoginAt !== null`), or a
   * grace period ("not asked again within 30 days of the last login"). When it
   * says yes and they have no factor yet, the login stops at setting one up;
   * when they have one, they're asked for it as usual. (Someone who set a
   * factor up is always asked — this only *adds* requirements, never waives.)
   */
  requiredWhen?: (ctx: MfaRequiredContext) => boolean | Promise<boolean>;
  /**
   * Wrong codes per account and browser before a 429. Default 10; the first
   * block lasts 15 minutes, each next one twice as long (up to a day).
   */
  maxFailures?: number;
}

/** What a login looks like, for `requiredWhen`: enough to judge its risk without reaching into the session. */
export interface MfaRequiredContext {
  userId: number;
  ip: string;
  userAgent: string | null;
  /** This browser brought our known-device cookie for this account (it fully logged in here before). */
  knownDevice: boolean;
  /** The session registry has a login for this account from this ip + browser before. */
  seenBefore: boolean;
  /** When this account last logged in (any device), ISO; null if never. */
  previousLoginAt: string | null;
  /** The account was created by this very login flow (signup or invite accept). */
  created: boolean;
}

export type MfaStage = "verify" | "setup";

/** A password-checked login waiting for its second factor stays usable this long. */
const PENDING_MS = 10 * 60_000;
/** Every session key of the second step; a finished login clears them. */
export const MFA_SESSION_KEYS = ["mfaUserId", "mfaStage", "mfaAt", "mfaCreated", "mfaTotpSecret", "mfaChallenge", "mfaChallengeAt"];

const codeBody = z.object({ code: z.string().min(1).max(64) });
const passkeyVerifyBody = z.object({ response: z.custom<AuthenticationResponseJSON>() });
const label = z.string().trim().max(60).optional();
/** On a fully logged-in session, changing factors needs the password again: a stolen cookie alone can't add or remove them. */
const password = z.string().max(1024).optional();
const totpConfirmBody = z.object({ code: z.string().min(1).max(16), label, password });
const passkeyRegisterBody = z.object({ response: z.custom<RegistrationResponseJSON>(), label, password });
const passwordBody = z.object({ password });
const removeBody = z.object({ id: z.number().int(), password });

type Caller = { userId: number; stage: MfaStage | "full"; created: boolean };

export interface MfaRoutesDeps {
  db: BetterSQLite3Database<any>;
  config: MfaConfig;
  /** Finishes the login (fresh session id, `authUserId`, known-device cookie, onLogin) once the second factor is in. */
  completeLogin: (request: FastifyRequest, reply: FastifyReply, userId: number, created: boolean) => Promise<void>;
  /** Known browsers: wrong codes from one don't block the owner's others. */
  devices: DeviceCookies;
  /** Wrong passwords on a logged-in session, per account: shared with changing the password, so a stolen cookie can't guess it. */
  reauthFailures: AttemptLimiter;
  /** Builds the risk context for `requiredWhen` from a request (device cookie + session history). */
  requiredContext: (request: FastifyRequest, userId: number, created: boolean) => MfaRequiredContext;
  notify: (event: SecurityEvent) => void;
  audit: (request: FastifyRequest, action: AuthAuditEvent["action"], outcome: AuthAuditEvent["outcome"], extra?: { userId?: number; detail?: string }) => void;
}

/**
 * Second factors for `single` mode. After the password, `begin` puts the
 * session in a half-logged-in state (`mfaUserId`, no `authUserId`), so
 * requireAuth and the vault routes still see nobody. Only these routes
 * accept it, to verify a factor (or set one up when it's required), and
 * then `completeLogin` makes it a real login.
 */
export function createMfaRoutes(deps: MfaRoutesDeps) {
  const { db, config, devices, reauthFailures, notify, audit } = deps;
  const store: MfaStore = createMfaStore(db, config.key, config.previousKeys ?? []);
  // Escalating: 10 tries per 15 minutes would still add up to a fair chance at a 6-digit code over months.
  const failures = createDbAttemptLimiter(db, "mfa-codes", {
    max: config.maxFailures ?? 10,
    windowMs: 15 * 60_000,
    escalate: { maxBlockMs: 24 * 60 * 60_000 },
  });

  /** Puts the session in the second-factor step: any earlier login on it ends here. */
  function begin(
    session: TypedSession,
    userId: number,
    stage: MfaStage,
    created: boolean,
    dropSession: (id: string) => void,
    provedAt: number = Date.now(),
  ): void {
    const oldId = session.get("id");
    if (oldId) dropSession(oldId);
    unsetSessionKeys(session, ["id", "authUserId", "loginAt", ...MFA_SESSION_KEYS]);
    session.set("mfaUserId", String(userId));
    session.set("mfaStage", stage);
    // Stamped with when the first step *proved itself*, not when this runs: a password
    // reset landing in between must kill the half-login (pending() compares it).
    session.set("mfaAt", String(provedAt));
    if (created) session.set("mfaCreated", "1");
  }

  /** The pending second step on this session, if any and still fresh. */
  function pending(session: TypedSession): { userId: number; stage: MfaStage; created: boolean } | undefined {
    const userId = session.get("mfaUserId");
    const stage = session.get("mfaStage");
    if (!userId || (stage !== "verify" && stage !== "setup")) return undefined;
    if (Date.now() - Number(session.get("mfaAt") ?? 0) > PENDING_MS) return undefined;
    const row = db
      .select({ disabledAt: user.disabledAt, sessionsValidAfter: user.sessionsValidAfter })
      .from(user)
      .where(eq(user.id, Number(userId)))
      .get();
    if (!row || row.disabledAt) return undefined;
    // A password change / "log out everywhere" since the password step began ends
    // this half-login too: it was proved with the password that no longer counts.
    if (row.sessionsValidAfter && Number(session.get("mfaAt") ?? 0) < row.sessionsValidAfter.getTime()) return undefined;
    return { userId: Number(userId), stage, created: session.get("mfaCreated") === "1" };
  }

  /**
   * MFA passkey challenges follow the same discipline as login/vault ones:
   * stamped at issue, five-minute life, consumed by the first attempt
   * (success or failure) so an assertion can't be replayed across retries.
   */
  const MFA_CHALLENGE_MS = 5 * 60_000;
  const stampMfaChallenge = (session: TypedSession, challenge: string) => {
    session.set("mfaChallenge", challenge);
    session.set("mfaChallengeAt", String(Date.now()));
  };
  const takeMfaChallenge = (session: TypedSession): string | undefined => {
    const challenge = session.get("mfaChallenge");
    const issuedAt = Number(session.get("mfaChallengeAt") ?? 0);
    unsetSessionKeys(session, ["mfaChallenge", "mfaChallengeAt"]);
    return challenge && Date.now() - issuedAt <= MFA_CHALLENGE_MS ? challenge : undefined;
  };

  function caller(request: FastifyRequest, reply: FastifyReply, allowed: Caller["stage"][]): Caller | undefined {
    const session = typedSession(request);
    const authUserId = session.get("authUserId");
    const found: Caller | undefined =
      authUserId !== undefined && sessionStatus(db, session) === "ok" ? { userId: Number(authUserId), stage: "full", created: false } : pending(session);
    if (!found) {
      reply.code(401).send({ error: "login required" });
      return undefined;
    }
    if (found.stage === "full" && passwordChangeRequired(session)) {
      reply.code(403).send({ error: "password change required", code: "password_change_required" });
      return undefined;
    }
    if (!allowed.includes(found.stage)) {
      reply.code(409).send({ error: found.stage === "full" ? "already logged in" : `finish the second step first (${found.stage})` });
      return undefined;
    }
    return found;
  }

  /** Wrong codes count per account and browser: a known browser of the owner has its own count. */
  const codeKey = (request: FastifyRequest, userId: number) => {
    const epoch = db.select({ epoch: user.devicesEpoch }).from(user).where(eq(user.id, userId)).get()?.epoch;
    return `${userId}:${devices.read(request, userId, epoch) ?? "-"}`;
  };
  const tooMany = (limiter: AttemptLimiter, key: string, reply: FastifyReply) => {
    const wait = limiter.blockedFor(key);
    if (wait > 0) reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
    return wait > 0;
  };
  const codeBlocked = (request: FastifyRequest, who: Caller, reply: FastifyReply) => {
    const blocked = tooMany(failures, codeKey(request, who.userId), reply);
    if (blocked) audit(request, "login.mfa", "blocked", { userId: who.userId });
    return blocked;
  };
  const codeFailed = (request: FastifyRequest, who: Caller, reply: FastifyReply, error: string) => {
    const blocked = failures.fail(codeKey(request, who.userId));
    audit(request, "login.mfa", "failed", { userId: who.userId, detail: blocked ? `${error}; now blocked` : error });
    if (blocked) notify({ userId: who.userId, kind: "mfa-blocked" });
    reply.code(401).send({ error });
  };
  const loggedIn = async (request: FastifyRequest, reply: FastifyReply, who: Caller) => {
    failures.clear(codeKey(request, who.userId));
    await deps.completeLogin(request, reply, who.userId, who.created);
  };

  /** Fully logged-in sessions re-type the password before changing factors; mid-login ones just did. */
  async function passwordOk(request: FastifyRequest, who: Caller, given: string | undefined, reply: FastifyReply): Promise<boolean> {
    if (who.stage !== "full") return true;
    if (tooMany(reauthFailures, String(who.userId), reply)) {
      audit(request, "reauth", "blocked", { userId: who.userId });
      return false;
    }
    const identity = db
      .select({ id: userIdentity.id, hash: userIdentity.passwordHash })
      .from(userIdentity)
      .where(and(eq(userIdentity.userId, who.userId), eq(userIdentity.provider, "local")))
      .get();
    // Reserve before verifying (cleared on success): counting only failures
    // afterwards lets parallel guesses all pass the check during the Argon2 window.
    reauthFailures.fail(String(who.userId));
    const provedAt = Date.now();
    if (!identity?.hash || !given || !(await verifyPasswordHash(identity.hash, given))) {
      audit(request, "reauth", "failed", { userId: who.userId });
      reply.code(401).send({ error: "wrong password" });
      return false;
    }
    // A rotation during the verify wins, as at login: the proof was of the old password.
    const still = db.select({ hash: userIdentity.passwordHash }).from(userIdentity).where(eq(userIdentity.id, identity.id)).get();
    const owner = db.select({ disabledAt: user.disabledAt, sessionsValidAfter: user.sessionsValidAfter }).from(user).where(eq(user.id, who.userId)).get();
    if (!still || still.hash !== identity.hash || !owner || owner.disabledAt || (owner.sessionsValidAfter && owner.sessionsValidAfter.getTime() > provedAt)) {
      audit(request, "reauth", "refused", { userId: who.userId, detail: "changed during reauth" });
      reply.code(403).send({ error: "session ended - log in again" });
      return false;
    }
    reauthFailures.clear(String(who.userId));
    return true;
  }

  /** Whether a second factor is required for this login: always-on (`required`) or conditional (`requiredWhen`). */
  const isRequired = async (ctx: MfaRequiredContext) =>
    Boolean(((await config.required?.(ctx.userId)) ?? false) || (config.requiredWhen ? await config.requiredWhen(ctx) : false));

  /** After a new authenticator or passkey: recovery codes the first time, and the login finishes if it was waiting on setup. */
  async function enrolled(request: FastifyRequest, reply: FastifyReply, who: Caller, factor: "totp" | "passkey") {
    const firstFactor = !store.list(who.userId).some((f) => f.kind === "recovery");
    const recoveryCodes = firstFactor ? store.newRecoveryCodes(who.userId) : undefined;
    const session = typedSession(request);
    unsetSessionKeys(session, ["mfaTotpSecret", "mfaChallenge", "mfaChallengeAt"]);
    if (who.stage === "setup") await deps.completeLogin(request, reply, who.userId, who.created);
    notify({ userId: who.userId, kind: "factor-added", factor });
    audit(request, "mfa.factor-added", "ok", { userId: who.userId, detail: factor });
    return { status: who.stage === "setup" ? "logged_in" : "added", ...(recoveryCodes ? { recoveryCodes } : {}) };
  }

  async function routes(app: FastifyInstance) {
    /** Where this session stands, and (once logged in) the person's factors. */
    app.get("/", async (request, reply) => {
      const who = caller(request, reply, ["verify", "setup", "full"]);
      if (!who) return;
      const factors = store.list(who.userId);
      return {
        stage: who.stage,
        required: await isRequired(deps.requiredContext(request, who.userId, who.created)),
        // Mid-login, only which kinds exist: enough to offer the right form.
        kinds: [...new Set(factors.map((f) => f.kind))],
        factors: who.stage === "full" ? factors : [],
      };
    });

    // --- the second step of a login ---------------------------------------

    app.post("/verify/totp", async (request, reply) => {
      const who = caller(request, reply, ["verify"]);
      if (!who || codeBlocked(request, who, reply)) return;
      const { code } = codeBody.parse(request.body);
      if (!store.verifyTotp(who.userId, code)) return codeFailed(request, who, reply, "wrong code");
      await loggedIn(request, reply, who);
      return { status: "logged_in" };
    });

    app.post("/verify/recovery", async (request, reply) => {
      const who = caller(request, reply, ["verify"]);
      if (!who || codeBlocked(request, who, reply)) return;
      const { code } = codeBody.parse(request.body);
      if (!store.useRecoveryCode(who.userId, code)) return codeFailed(request, who, reply, "wrong code");
      await loggedIn(request, reply, who);
      const left = store.list(who.userId).find((f) => f.kind === "recovery")?.remaining ?? 0;
      return { status: "logged_in", recoveryCodesLeft: left };
    });

    app.post("/verify/passkey/options", async (request, reply) => {
      const who = caller(request, reply, ["verify"]);
      if (!who) return;
      const passkeys = store.passkeys(who.userId);
      if (passkeys.length === 0) return reply.code(404).send({ error: "no passkey set up" });
      const options = await generateAuthenticationOptions({
        rpID: config.webauthn.rpID,
        allowCredentials: passkeys.map((p) => ({ id: p.credentialId })),
        userVerification: "required",
      });
      stampMfaChallenge(typedSession(request), options.challenge);
      return { options };
    });

    app.post("/verify/passkey", async (request, reply) => {
      const who = caller(request, reply, ["verify"]);
      if (!who || codeBlocked(request, who, reply)) return;
      const { response } = passkeyVerifyBody.parse(request.body);
      const session = typedSession(request);
      const challenge = takeMfaChallenge(session);
      const passkey = store.passkeys(who.userId).find((p) => p.credentialId === response?.id);
      if (!challenge || !passkey) return codeFailed(request, who, reply, "passkey verification failed");
      let newCounter: number;
      try {
        ({ newCounter } = await verifyPasskeyAuthentication(config.webauthn, response, challenge, {
          id: passkey.credentialId,
          publicKey: new Uint8Array(passkey.publicKey),
          counter: passkey.counter,
        }));
      } catch {
        return codeFailed(request, who, reply, "passkey verification failed");
      }
      // A counter that didn't go up means a cloned authenticator, except 0 -> 0 (synced passkeys don't count).
      if (!(newCounter > passkey.counter || (newCounter === 0 && passkey.counter === 0))) return codeFailed(request, who, reply, "passkey verification failed");
      if (!store.passkeyUsed(passkey.id, newCounter, passkey.counter)) return codeFailed(request, who, reply, "passkey verification failed");
      await loggedIn(request, reply, who);
      return { status: "logged_in" };
    });

    // --- setting up factors (mid-login when required, or later) -------------

    app.post("/totp/setup", async (request, reply) => {
      const who = caller(request, reply, ["setup", "full"]);
      if (!who) return;
      const secret = generateTotpSecret();
      // Kept in the encrypted session cookie until a code proves the app has it.
      typedSession(request).set("mfaTotpSecret", secret);
      const email = db.select({ email: user.email }).from(user).where(eq(user.id, who.userId)).get()?.email ?? String(who.userId);
      return { secret, uri: totpUri(secret, email, config.issuer) };
    });

    app.post("/totp/confirm", async (request, reply) => {
      const who = caller(request, reply, ["setup", "full"]);
      if (!who || codeBlocked(request, who, reply)) return;
      const body = totpConfirmBody.parse(request.body);
      if (!(await passwordOk(request, who, body.password, reply))) return;
      const secret = typedSession(request).get("mfaTotpSecret");
      if (!secret) return reply.code(409).send({ error: "start the setup first" });
      const step = verifyTotp(base32Decode(secret), body.code, Date.now());
      if (step === null) return codeFailed(request, who, reply, "wrong code; check the time on your phone");
      store.addTotp(who.userId, secret, body.label || "Authenticator app", step);
      return enrolled(request, reply, who, "totp");
    });

    app.post("/passkey/options", async (request, reply) => {
      const who = caller(request, reply, ["setup", "full"]);
      if (!who) return;
      const email = db.select({ email: user.email }).from(user).where(eq(user.id, who.userId)).get()?.email ?? String(who.userId);
      const options = await generateRegistrationOptions({
        rpName: config.webauthn.rpName,
        rpID: config.webauthn.rpID,
        userName: email,
        userID: Buffer.from(String(who.userId), "utf8"),
        excludeCredentials: store.passkeys(who.userId).map((p) => ({ id: p.credentialId })),
        authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      });
      stampMfaChallenge(typedSession(request), options.challenge);
      return { options };
    });

    app.post("/passkey", async (request, reply) => {
      const who = caller(request, reply, ["setup", "full"]);
      if (!who) return;
      const body = passkeyRegisterBody.parse(request.body);
      if (!(await passwordOk(request, who, body.password, reply))) return;
      const challenge = takeMfaChallenge(typedSession(request));
      if (!challenge) return reply.code(409).send({ error: "start the setup first" });
      let credential: Awaited<ReturnType<typeof verifyPasskeyRegistration>>;
      try {
        credential = await verifyPasskeyRegistration(config.webauthn, body.response, challenge);
      } catch {
        return reply.code(400).send({ error: "passkey registration could not be verified" });
      }
      try {
        store.addPasskey(who.userId, credential, body.label || "Passkey");
      } catch {
        return reply.code(409).send({ error: "that passkey is already registered" });
      }
      return enrolled(request, reply, who, "passkey");
    });

    app.post("/recovery", async (request, reply) => {
      const who = caller(request, reply, ["full"]);
      if (!who) return;
      const body = passwordBody.parse(request.body);
      if (!(await passwordOk(request, who, body.password, reply))) return;
      if (store.primaryKinds(who.userId).length === 0) return reply.code(409).send({ error: "set up an authenticator app or passkey first" });
      const recoveryCodes = store.newRecoveryCodes(who.userId);
      notify({ userId: who.userId, kind: "recovery-codes-replaced" });
      audit(request, "mfa.recovery-codes", "ok", { userId: who.userId });
      return { recoveryCodes };
    });

    app.post("/remove", async (request, reply) => {
      const who = caller(request, reply, ["full"]);
      if (!who) return;
      const body = removeBody.parse(request.body);
      if (!(await passwordOk(request, who, body.password, reply))) return;
      const factor = store.list(who.userId).find((f) => f.id === body.id);
      if (!factor) return reply.code(404).send({ error: "no such factor" });
      if (factor.kind === "recovery") return reply.code(400).send({ error: "recovery codes are replaced, not removed" });
      const others = store.list(who.userId).filter((f) => f.kind !== "recovery" && f.id !== factor.id);
      if (others.length === 0 && (await isRequired(deps.requiredContext(request, who.userId, false))))
        return reply.code(409).send({ error: "two-step login is required: add another factor first" });
      store.remove(who.userId, factor.id);
      notify({ userId: who.userId, kind: "factor-removed", factor: factor.kind });
      audit(request, "mfa.factor-removed", "ok", { userId: who.userId, detail: factor.kind });
      return { status: "removed" };
    });
  }

  return { store, begin, pending, routes, requiredFor: isRequired };
}
