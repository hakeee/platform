import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createInviteStore } from "../invites.js";
import { createEmailTokenStore, type EmailTokenKind } from "../emailTokens.js";
import { createSessionStore, hashSessionId } from "../sessions.js";
import { createApiTokenStore } from "../apiTokens.js";
import { z } from "zod";
import { createDbAttemptLimiter, ipBucket, type AttemptLimit } from "../attemptLimiter.js";
import { createDeviceCookies, deriveDeviceKey } from "../auth/device.js";
import { auditor, securityNotifier, type AuditHandler, type AuthAuditEvent, type SecurityEventHandler } from "../securityEvents.js";
import { buildAuthorizationRequest, buildLogoutUrl, createOidcClient, handleOidcCallback, oidcProviderId, type OidcConfig } from "../auth/oidc.js";
import { verifyLogoutToken } from "../auth/logoutToken.js";
import { hashPassword, needsRehash, verifyPasswordHash } from "../auth/password.js";
import { passwordPolicyProblem, resolvedMinLength, type PasswordPolicy } from "../auth/passwordPolicy.js";
import { resolveOidcAccount, type OidcLoginError } from "../auth/accountResolution.js";
import type { AuthMode } from "../auth/mode.js";
import { normalizeEmail, user, userIdentity, vaultUnlockMethod } from "../schema.js";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { createPasskeyAuthenticationChallenge, verifyPasskeyAuthentication, type WebauthnConfig } from "../crypto/webauthn.js";
import { unlockWithPasskey } from "../crypto/vault.js";
import { sessionCacheInternals } from "../sessionCache.js";
import { typedSession, unsetSessionKeys, type TypedSession } from "../session.js";
import { randomBytes, randomUUID } from "node:crypto";
import type { SessionCache } from "../sessionCache.js";
import { endOtherSessions, passwordChangeRequired, revokeSession, sessionStatus, type SelfServiceAuthorizer } from "../accountStatus.js";
import { crossSiteGuard } from "../requireAuth.js";
import { routeErrorHandler } from "./errors.js";
import { createMfaRoutes, MFA_SESSION_KEYS, type MfaConfig } from "./mfa.js";

/**
 * A stand-in name for an account made without one: the email's local part,
 * never the address itself (names show on schedules, feeds and booking pages).
 */
export const nameFromEmail = (email: string) => email.split("@")[0]!.trim() || "New user";
/** The person's name from an IdP's claims (`name`, else given + family name), if it has one. */
const claimedName = (claims: Record<string, unknown> | undefined) => {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const name = text(claims?.name) || [text(claims?.given_name), text(claims?.family_name)].filter(Boolean).join(" ");
  return name ? name.slice(0, 80) : undefined;
};

// Secret inputs are capped: every login attempt pays full Argon2 over the
// input, and the MFA reauth paths already cap at 1024 — a longer password
// set here could never be re-entered there.
const loginBodySchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(1024),
  /** With open signup: `false` never makes an account (a login form, where a mistyped email shouldn't); left out, an unknown email does. */
  create: z.boolean().optional(),
  /** What a new account is called. Default: the email's first part. */
  name: z.string().trim().min(1).max(100).optional(),
});
// Length/breach are checked against the app's password policy in the handlers (400 with its message), not here.
const acceptInviteBodySchema = z.object({ password: z.string().min(1).max(1024) });
const passkeyLoginBodySchema = z.object({
  response: z.custom<AuthenticationResponseJSON>((v) => typeof v === "object" && v !== null && typeof (v as { id?: unknown }).id === "string"),
  /** Base64url; only from a vault passkey, and then it unlocks the vault too. */
  prfOutput: z.string().min(1).optional(),
});
/** A passkey login's challenge stays usable this long. */
const PASSKEY_LOGIN_MS = 5 * 60_000;
const PASSKEY_LOGIN_KEYS = ["passkeyLoginChallenge", "passkeyLoginUser", "passkeyLoginAt"];
/** Discoverable (usernameless) passkey login: the account is known only from the assertion. */
const PASSKEY_DISCOVER_KEYS = ["passkeyDiscoverChallenge", "passkeyDiscoverAt"];

const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(1).max(1024),
});
const resetRequestBodySchema = z.object({ email: z.email() });
const tokenBodySchema = z.object({ token: z.string().min(1) });
const resetConfirmBodySchema = z.object({
  token: z.string().min(1),
  password: z.string().min(1).max(1024),
});
const emailChangeRequestBodySchema = z.object({
  newEmail: z.email(),
  currentPassword: z.string().min(1).max(1024),
});

/** What `emailTokens.deliver` gets: everything for the email, including the one-time link token. */
export interface EmailTokenMail {
  kind: EmailTokenKind;
  userId: number;
  /** The address the link is sent to (the new address for `change-email`). */
  email: string;
  /** `change-email` only: the address the account will move to. */
  newEmail?: string;
  token: string;
  expiresAt: string;
}

/** Handed to `onLogin` after every successful login. */
export interface LoginEvent {
  userId: number;
  /** This login created the account (open signup, a first OIDC login, or the very first account). */
  created: boolean;
  provider: "local" | "oidc";
  /** The ID token's claims, for OIDC logins - e.g. to map IdP roles. */
  claims?: Record<string, unknown>;
}

export interface AuthRoutesConfig {
  db: BetterSQLite3Database<any>;
  mode: AuthMode;
  /**
   * One identity provider, or several (per install): `GET /oidc/providers` lists
   * them and `/oidc/login?provider=<id>` picks one (default: the first). Each
   * config's `id` (default: its issuer URL) names it in URLs and sessions.
   */
  oidc?: OidcConfig | readonly OidcConfig[];
  /** Where to send the browser after a successful OIDC login (your web app's own origin). */
  postLoginRedirectUrl: string;
  /**
   * The same cache passed to createVaultRoutes. With it, logout also drops
   * the session's DEK. Without it, the DEK stays in memory until the idle
   * timeout, and a copy of the old cookie (stateless, so still valid) can
   * still use the vault until then.
   */
  sessionCache?: SessionCache;
  /**
   * Whether logging in with an unknown account creates it. `"open"`
   * (default): the first login for an email (or an OIDC identity) creates
   * the account. `"closed"`: only the very first account is created this
   * way - it becomes the owner - and the rest are created by the app (see
   * `createAccountStore`), or linked by email for OIDC. Invite links and
   * other providers can build on `"closed"` later.
   */
  signup?: "open" | "closed";
  /**
   * Production acknowledgement for open signup: with `NODE_ENV=production`,
   * `createAuthRoutes` refuses to start unless signup is `"closed"` or this is
   * `true` — open registration on the internet is how first-visitor account
   * (and root, via IAM) claims happen.
   */
  allowOpenSignup?: boolean;
  /**
   * Production acknowledgement for auth mode `"none"`: with
   * `NODE_ENV=production`, `createAuthRoutes` refuses to start in that mode
   * unless this is `true`. Only for a deployment no one but its owner can
   * reach (a home LAN, a VPN): every request runs as the one implicit user,
   * so the vault's passphrase is the only gate, and anything that works
   * without the vault is open to anyone on that network.
   */
  allowNoLogin?: boolean;
  /**
   * With closed signup: the only email allowed to create the very first
   * account (case-insensitive). OIDC logins also need the IdP to say the
   * email is verified. Without it, whoever logs in first on an empty
   * database becomes the owner. A single-mode login can't prove it owns
   * the email, so keep the server private until that first account exists.
   */
  bootstrapEmail?: string;
  /** Runs after every successful login, before the response - e.g. IAM role mapping. */
  onLogin?: (event: LoginEvent) => void | Promise<void>;
  /** May refuse self-service actions (here: `auth:changePassword`) with a 403. Default: allowed. */
  authorize?: SelfServiceAuthorizer;
  /**
   * Failed logins allowed within the window before a 429. `perAccountIp`
   * (default 10) counts one account from one IP, so a stranger can't lock
   * the owner out; `perAccount` (default 100) counts an account from
   * everywhere, against guessing spread over many addresses; `perIp`
   * (default 50) counts one address across accounts. Window: 15 minutes.
   * Addresses are counted per IPv4 address or IPv6 /64. Behind a proxy, set
   * Fastify's `trustProxy` so the IP is the client's.
   *
   * A browser the account has fully logged in from before (a "known device"
   * cookie) is counted on its own instead (`perAccountIp` per device), so
   * guessing from elsewhere can't lock the owner out of their own browsers.
   */
  loginLimits?: { perAccountIp?: number; perAccount?: number; perIp?: number; windowMs?: number };
  /**
   * The known-device cookie (see `loginLimits`). `key`: HMAC key; default
   * derived from the MFA key, or a random one per process (devices are then
   * forgotten on restart). `secure`: HTTPS only; default when the request
   * came over HTTPS.
   */
  deviceCookie?: { key?: Buffer; secure?: boolean };
  /**
   * Told about changes to how someone logs in (password changed, factors
   * added or removed, new recovery codes, too many wrong codes), e.g. to
   * email them. Runs after the change; a failure is logged, nothing more.
   */
  onSecurityEvent?: SecurityEventHandler;
  /** Every login, failed attempt, block and security change, for an audit trail (see `AuthAuditEvent`). */
  onAudit?: AuditHandler;
  /**
   * Second factors for `single` mode (authenticator apps, login passkeys,
   * recovery codes), served under `/mfa`. Without it, a correct password
   * logs in, as before.
   */
  mfa?: MfaConfig;
  /**
   * OIDC: whether a verified email at the IdP may link to an existing
   * account that has no identity there yet — and only onto an account that
   * already proved it owns that email address (pre-hijacking guard: a merely
   * typed, unverified account is never linked into). Default true. Give a
   * function to keep some accounts out (the app's root), or false when people
   * only join by invite (the production setting).
   */
  linkByEmail?: boolean | ((userId: number) => boolean | Promise<boolean>);
  /**
   * OIDC: refuse ID tokens that don't show a second factor. `true` checks
   * that `amr` lists "mfa"; a function decides from the claims itself.
   */
  oidcRequireMfa?: boolean | ((claims: Record<string, unknown>) => boolean);
  /**
   * One-tap passkey login for a remembered browser (`single` mode). After a
   * full login the browser keeps the known-device cookie; the login page
   * then asks `GET /remembered` and offers "Log in as <name> with a passkey".
   * The cookie only picks the account: `POST /passkey/options` and
   * `POST /passkey` still need one of that account's passkeys, with user
   * verification (PIN or fingerprint), which counts as the second factor.
   * A vault passkey also unlocks the vault in the same tap (needs
   * `sessionCache`); a login passkey (`mfa`) only logs in.
   * `webauthn`: usually the same as the vault routes'.
   */
  passkeyLogin?: { webauthn: WebauthnConfig };
  /**
   * One-time email links (single mode): password reset, email verification and
   * email change, served under `/password-reset` and `/email`. `deliver` sends
   * the link (build the URL from configuration, never a request); without it
   * those routes answer 404. A reset changes the *login* password only — it
   * never touches the vault passphrase. Lifetimes default to 60 minutes
   * (reset, change) and a day (verify).
   */
  emailTokens?: {
    deliver(mail: EmailTokenMail): void | Promise<void>;
    resetMinutes?: number;
    verifyMinutes?: number;
    changeMinutes?: number;
    /** Passwordless sign-in links (`POST /email-login/request|confirm`): a login, so short-lived. Default 15 minutes. */
    loginMinutes?: number;
  };
  /**
   * The password policy for passwords set through these routes (signup, invite
   * accept, change, reset): minimum length (default 8) and a breached-password
   * checker on top of the built-in common-password list. Existing shorter
   * passwords still log in; the policy applies when one is set.
   */
  passwordPolicy?: PasswordPolicy;
  /**
   * The web app's origins: state-changing requests from any other origin are
   * refused (403) before anything runs — the login-CSRF guard (see
   * `crossSiteGuard`). Without it, mount the guard (or module-host's
   * `hardenApp`) app-wide; `productionProblems` in the kit already requires
   * knowing the origins in production.
   */
  webOrigins?: readonly string[];
}

/** The default `oidcRequireMfa` check: the IdP says the login used more than one factor. */
export function amrShowsMfa(claims: Record<string, unknown>): boolean {
  return Array.isArray(claims.amr) && claims.amr.includes("mfa");
}

/**
 * `mode`'s login flows. Independent of vault unlock, which lives in
 * routes/vault.ts - see requireAuth.ts for how the two connect (unlock
 * routes sit behind the same `authUserId` session check these routes
 * set).
 */
export function createAuthRoutes(config: AuthRoutesConfig) {
  // Production posture enforced at construction (NODE_ENV=production): the two
  // configs that must never silently ship — no login at all, and open signup.
  if (process.env.NODE_ENV === "production") {
    if (config.mode === "none" && config.allowNoLogin !== true)
      throw new Error(
        "auth mode 'none' has no login at all - refusing to start in production (or set allowNoLogin: true for a deployment only its owner can reach)",
      );
    if (config.signup !== "closed" && config.allowOpenSignup !== true)
      throw new Error("signup must be 'closed' in production (or set allowOpenSignup: true to acknowledge open registration)");
  }
  const { db, mode, postLoginRedirectUrl, sessionCache, onLogin } = config;
  const oidcConfigs: readonly OidcConfig[] = config.oidc ? (Array.isArray(config.oidc) ? config.oidc : [config.oidc]) : [];
  /** The provider config for an id (the first configured when none is named). */
  const oidcProvider = (id?: string): OidcConfig | undefined => (id === undefined ? oidcConfigs[0] : oidcConfigs.find((c) => oidcProviderId(c) === id));
  const invites = createInviteStore(db);
  const emailTokens = createEmailTokenStore(db);
  const sessions = createSessionStore(db);
  const apiTokens = createApiTokenStore(db);
  // Invite tokens are unguessable; this only keeps someone from hammering the lookup.
  const inviteMisses = createDbAttemptLimiter(db, "invite-misses", { max: 20, windowMs: 15 * 60_000 });
  const emailTokenMisses = createDbAttemptLimiter(db, "email-token-misses", { max: 20, windowMs: 15 * 60_000 });
  const resetRequests = createDbAttemptLimiter(db, "reset-requests", { max: 5, windowMs: 15 * 60_000 });
  const loginLinkRequests = createDbAttemptLimiter(db, "login-link-requests", { max: 5, windowMs: 15 * 60_000 });
  // Account creations per address: failed-logins limiting never sees successes, so open
  // signup otherwise mints unlimited accounts (and verification mails) from one IP.
  const signupCreations = createDbAttemptLimiter(db, "signup-creations", { max: 10, windowMs: 15 * 60_000 });
  // Mail issued per account across all source IPs (the per-(email,IP) caps above rotate away):
  // reset + sign-in + verify + change links share one hourly budget per account.
  const accountMail = createDbAttemptLimiter(db, "mail-account", { max: 5, windowMs: 60 * 60_000 });
  const targetMail = createDbAttemptLimiter(db, "mail-target", { max: 5, windowMs: 60 * 60_000 });
  const mayLinkByEmail = async (userId: number) => (typeof config.linkByEmail === "function" ? await config.linkByEmail(userId) : config.linkByEmail !== false);
  const oidcMfaOk = (claims: Record<string, unknown>) =>
    !config.oidcRequireMfa || (typeof config.oidcRequireMfa === "function" ? config.oidcRequireMfa(claims) : amrShowsMfa(claims));
  const windowMs = config.loginLimits?.windowMs ?? 15 * 60_000;
  const perAccountIp = createDbAttemptLimiter(db, "login-account-ip", { max: config.loginLimits?.perAccountIp ?? 10, windowMs } satisfies AttemptLimit);
  const perAccount = createDbAttemptLimiter(db, "login-account", { max: config.loginLimits?.perAccount ?? 100, windowMs });
  const perIp = createDbAttemptLimiter(db, "login-ip", { max: config.loginLimits?.perIp ?? 50, windowMs });
  const perDevice = createDbAttemptLimiter(db, "login-device", { max: config.loginLimits?.perAccountIp ?? 10, windowMs });
  const discoverableFailures = createDbAttemptLimiter(db, "passkey-discoverable", { max: 10, windowMs: 15 * 60_000 });
  const devices = createDeviceCookies({
    key: config.deviceCookie?.key ?? (config.mfa ? deriveDeviceKey(config.mfa.key) : randomBytes(32)),
    secure: config.deviceCookie?.secure,
  });
  // Wrong passwords on a logged-in session (changing the password or factors), per account: a stolen
  // cookie mustn't be a way to guess the password. Escalating, like second-factor codes.
  const reauthFailures = createDbAttemptLimiter(db, "reauth", { max: 10, windowMs: 15 * 60_000, escalate: { maxBlockMs: 24 * 60 * 60_000 } });
  let logError: (error: unknown) => void = (error) => console.error("vault-service: onSecurityEvent failed", error);
  const notify = securityNotifier(config.onSecurityEvent, (error) => logError(error));
  const record = auditor(config.onAudit, (error) => logError(error));
  /** An audit event from this request. */
  const audit = (
    request: FastifyRequest,
    action: AuthAuditEvent["action"],
    outcome: AuthAuditEvent["outcome"],
    extra: Partial<Omit<AuthAuditEvent, "action" | "outcome" | "ip">> = {},
  ) => record({ action, outcome, ip: request.ip, ...extra });

  /** Issues an email-link token and delivers it; a delivery failure is logged, never shown. False when email links aren't configured. */
  async function issueAndDeliver(request: FastifyRequest, kind: EmailTokenKind, userId: number, email: string, newEmail?: string): Promise<boolean> {
    if (!config.emailTokens) return false;
    const configured =
      kind === "reset"
        ? config.emailTokens.resetMinutes
        : kind === "verify"
          ? config.emailTokens.verifyMinutes
          : kind === "login"
            ? config.emailTokens.loginMinutes
            : config.emailTokens.changeMinutes;
    const { token, expiresAt } = emailTokens.issue(userId, kind, { newEmail, minutes: configured });
    try {
      await config.emailTokens.deliver({ kind, userId, email, ...(newEmail ? { newEmail } : {}), token, expiresAt: expiresAt.toISOString() });
    } catch (error) {
      request.log.error({ err: error }, "vault-service: delivering an email token failed");
    }
    return true;
  }

  /** The open token of `kind` behind a link, or sends the generic miss reply (404/429) and returns undefined. */
  function openEmailToken(
    request: FastifyRequest,
    reply: FastifyReply,
    token: string,
    kind: EmailTokenKind,
    auditAction: "password.reset" | "email.verify" | "email.change" | "email.login",
  ) {
    const wait = emailTokenMisses.blockedFor(ipBucket(request.ip));
    if (wait > 0) {
      audit(request, auditAction, "blocked");
      reply.code(429).header("retry-after", wait).send({ error: "too many attempts; try again later" });
      return undefined;
    }
    const found = emailTokens.find(token);
    if (!found || found.kind !== kind) {
      audit(request, auditAction, "failed");
      emailTokenMisses.fail(ipBucket(request.ip));
      reply.code(404).send({ error: "this link has expired or was already used - ask for a new one" });
      return undefined;
    }
    return found;
  }

  /** The logged-in user of this session, or sends the 401 the password-change route sends. */
  function requireLoggedIn(request: FastifyRequest, reply: FastifyReply): number | undefined {
    const session = typedSession(request);
    const authUserId = session.get("authUserId");
    if (authUserId === undefined || sessionStatus(db, session) !== "ok") {
      if (authUserId !== undefined) session.delete();
      reply.code(401).send({ error: "login required" });
      return undefined;
    }
    if (passwordChangeRequired(session)) {
      reply.code(403).send({ error: "password change required", code: "password_change_required" });
      return undefined;
    }
    return Number(authUserId);
  }

  const bootstrapEmail = config.bootstrapEmail?.trim().toLowerCase() || undefined;
  /** Whether a login for an unknown account may create it. `verified`: the email is known to be the person's (OIDC). */
  const signupOpen = async (email: string | undefined, verified: boolean) => {
    if (config.signup !== "closed") return true;
    if ((await db.select({ id: user.id }).from(user).limit(1)).length > 0) return false;
    return bootstrapEmail === undefined || (verified && email?.toLowerCase() === bootstrapEmail);
  };

  // Unknown accounts still get a full password check, against a hash of
  // nothing anyone knows, so the response time doesn't reveal which emails
  // have an account.
  let dummyHash: Promise<string> | undefined;
  const burnPasswordCheck = async (password: string) => {
    dummyHash ??= hashPassword(randomBytes(32).toString("hex"));
    await verifyPasswordHash(await dummyHash, password);
  };

  // Discovery hits the issuer over the network - cached per provider with a TTL
  // (10 minutes: IdP key rotation is picked up without a restart, and a transient
  // outage's rejected promise is evicted immediately instead of poisoning logins
  // until restart).
  const OIDC_CACHE_MS = 10 * 60_000;
  function ttlCached<T>(cache: Map<string, { promise: Promise<T>; expiresAt: number }>, key: string, make: () => Promise<T>): Promise<T> {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.promise;
    const promise = make();
    const entry = { promise, expiresAt: Date.now() + OIDC_CACHE_MS };
    cache.set(key, entry);
    promise.catch(() => {
      if (cache.get(key) === entry) cache.delete(key);
    });
    return promise;
  }
  const oidcClients = new Map<string, { promise: ReturnType<typeof createOidcClient>; expiresAt: number }>();
  function getOidcClient(provider: OidcConfig) {
    return ttlCached(oidcClients, oidcProviderId(provider), () => createOidcClient(provider));
  }
  /** JWKS documents by issuer, for back-channel logout verification (TTL-cached like discovery). */
  const jwksByIssuer = new Map<string, { promise: Promise<unknown>; expiresAt: number }>();
  function jwksFor(issuer: string): Promise<unknown> {
    return ttlCached(jwksByIssuer, issuer, async () => {
      const provider = oidcConfigs.find((c) => c.issuerUrl.replace(/\/+$/, "") === issuer.replace(/\/+$/, ""));
      if (!provider) throw new Error("unknown issuer");
      const client = await getOidcClient(provider);
      const jwksUri = client.serverMetadata().jwks_uri;
      if (!jwksUri) throw new Error("issuer has no jwks_uri");
      const response = await fetch(jwksUri, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error("jwks fetch failed");
      return response.json();
    });
  }

  /**
   * Marks the session logged in with a fresh session id. Rotating it means
   * a vault left unlocked under the old id (another login in this browser)
   * can't carry over to the new one.
   */
  function startLogin(session: TypedSession, userId: number, secondFactor = false, provedAt: number = Date.now()): void {
    const oldId = session.get("id");
    if (oldId) {
      sessionCache?.dropSession(oldId);
      sessions.revokeBySessionId(oldId);
    }
    session.set("id", randomUUID());
    session.set("authUserId", String(userId));
    // Compared with the user's sessions_valid_after ("log out everywhere"). Stamped
    // with when the credential proved itself, not now: a reset landing between
    // proof and completion must end this login, not be outrun by its stamp.
    session.set("loginAt", String(provedAt));
    // Stamped for policy step-up conditions (`authFactsOf`): this login completed a second factor.
    unsetSessionKeys(session, ["authMfa"]);
    if (secondFactor) session.set("authMfa", "1");
  }

  /** A real login: fresh session id, a known-device cookie for password and passkey logins, then the app's onLogin. */
  async function completeLogin(
    request: FastifyRequest,
    reply: FastifyReply,
    userId: number,
    created: boolean,
    provider: "local" | "oidc",
    claims?: Record<string, unknown>,
    how: string = provider,
    secondFactor = false,
    provedAt?: number,
  ) {
    const session = typedSession(request);
    unsetSessionKeys(session, [...MFA_SESSION_KEYS, ...PASSKEY_LOGIN_KEYS, ...PASSKEY_DISCOVER_KEYS]);
    startLogin(session, userId, secondFactor, provedAt ?? Date.now());
    const sessionId = session.get("id");
    const userAgent = request.headers["user-agent"] ?? null;
    // Before recording: is this a device (ip + browser) this account has logged in from before?
    const history = sessions.deviceHistory(userId, request.ip, userAgent);
    if (sessionId)
      sessions.create({
        sessionId,
        userId,
        ip: request.ip,
        userAgent,
        sid: provider === "oidc" ? (session.get("oidcSid") ?? null) : null,
      });
    // The sid now lives on the session row only; the cookie must not carry a stale copy into a later login.
    if (provider === "oidc") unsetSessionKeys(session, ["oidcSid"]);
    // A returning account on a never-seen device: worth telling them about right away.
    if (!created && history.returning && !history.known) notify({ userId, kind: "new-device", ip: request.ip, userAgent });
    // Admin-set temporary passwords (accounts.create/resetPassword) must be replaced
    // before anything else: stamp it on the session; requireAuth blocks the rest.
    const [identity] = await db
      .select({ mustChangePassword: userIdentity.mustChangePassword })
      .from(userIdentity)
      .where(and(eq(userIdentity.userId, userId), eq(userIdentity.provider, "local")));
    if (identity?.mustChangePassword) session.set("mustChangePassword", "1");
    else unsetSessionKeys(session, ["mustChangePassword"]);
    if (provider === "local") devices.issue(request, reply, userId, devicesEpochOf(userId));
    db.update(user).set({ lastLoginAt: new Date() }).where(eq(user.id, userId)).run();
    audit(request, "login", "ok", { userId, detail: how });
    await onLogin?.({ userId, created, provider, ...(claims ? { claims } : {}) });
  }

  const devicesEpochOf = (userId: number): number => db.select({ epoch: user.devicesEpoch }).from(user).where(eq(user.id, userId)).get()?.epoch ?? 0;

  /**
   * Did the world move since a password proof began? The proof is stamped
   * (`provedAt`) *before* the slow Argon2 verify, because a rotation landing
   * during verification produces a fresh `sessionsValidAfter` that a stamp
   * taken afterwards would outrun. Re-reading the hash (and the cut-off)
   * after the verify makes rotation-during-login lose instead of win.
   */
  const passwordStillCurrent = (userId: number, identityId: number, hash: string, provedAt: number, checkDisabled = true): boolean => {
    const current = db.select({ passwordHash: userIdentity.passwordHash }).from(userIdentity).where(eq(userIdentity.id, identityId)).get();
    if (!current || current.passwordHash !== hash) return false;
    const row = db.select({ disabledAt: user.disabledAt, sessionsValidAfter: user.sessionsValidAfter }).from(user).where(eq(user.id, userId)).get();
    if (!row || (checkDisabled && row.disabledAt)) return false;
    if (row.sessionsValidAfter && row.sessionsValidAfter.getTime() > provedAt) return false;
    return true;
  };

  /** The risk context `requiredWhen` judges a password login by: device cookie + session history. */
  const mfaRequiredContext = (request: FastifyRequest, userId: number, created: boolean) => {
    const userAgent = request.headers["user-agent"] ?? null;
    const history = sessions.deviceHistory(userId, request.ip, userAgent);
    return {
      userId,
      ip: request.ip,
      userAgent,
      knownDevice: devices.read(request, userId, devicesEpochOf(userId)) !== undefined,
      seenBefore: history.known,
      previousLoginAt: history.previousLoginAt,
      created,
    };
  };

  const mfa =
    config.mfa && mode === "single"
      ? createMfaRoutes({
          db,
          config: config.mfa,
          // The second step just completed, so this login stamps its second-factor fact.
          completeLogin: (request, reply, userId, created) => completeLogin(request, reply, userId, created, "local", undefined, "local", true),
          devices,
          reauthFailures,
          requiredContext: mfaRequiredContext,
          notify,
          audit,
        })
      : undefined;

  /**
   * The first step proved itself (password, or a sign-in link): logged in, or on
   * to the second step when the person has (or must have) one. `how` names the
   * first step in the login audit ("local", or "email-link" from a magic link).
   */
  async function passwordAccepted(
    request: FastifyRequest,
    reply: FastifyReply,
    userId: number,
    created: boolean,
    how = "local",
    provedAt: number = Date.now(),
  ) {
    const session = typedSession(request);
    // The world may have moved since the proof (admin reset/disable during the awaits):
    // a completion stamped after such a cutoff would otherwise survive it.
    if (!created) {
      const [row] = await db.select({ disabledAt: user.disabledAt, sessionsValidAfter: user.sessionsValidAfter }).from(user).where(eq(user.id, userId));
      if (row?.disabledAt || (row?.sessionsValidAfter && row.sessionsValidAfter.getTime() > provedAt)) {
        audit(request, "login.password", "refused", { userId, detail: "changed during login" });
        return reply.code(403).send({ error: "session ended - log in again" });
      }
    }
    if (mfa) {
      const kinds = mfa.store.primaryKinds(userId);
      if (kinds.length > 0 || (await mfa.requiredFor(mfaRequiredContext(request, userId, created)))) {
        mfa.begin(
          session,
          userId,
          kinds.length > 0 ? "verify" : "setup",
          created,
          (id) => {
            sessionCache?.dropSession(id);
            sessions.revokeBySessionId(id);
          },
          provedAt,
        );
        audit(request, "login.password", "ok", { userId, detail: kinds.length > 0 ? "second step" : "second step setup" });
        return kinds.length > 0 ? { status: "mfa_required", factors: kinds } : { status: "mfa_setup_required" };
      }
    }
    await completeLogin(request, reply, userId, created, "local", undefined, how, false, provedAt);
    return { status: "logged_in" };
  }

  /** Disabled accounts can't log in. Checked after the credentials, so it doesn't reveal which accounts exist. */
  const isDisabled = async (userId: number) => Boolean((await db.select({ disabledAt: user.disabledAt }).from(user).where(eq(user.id, userId)))[0]?.disabledAt);

  /** Every passkey that can log in to `userId`: vault passkeys (with PRF, so they unlock too) and login passkeys. */
  async function loginPasskeys(userId: number) {
    const vault = (
      await db
        .select()
        .from(vaultUnlockMethod)
        .where(and(eq(vaultUnlockMethod.userId, userId), eq(vaultUnlockMethod.method, "passkey")))
    ).flatMap((m) =>
      m.credentialId && m.publicKey
        ? [
            {
              kind: "vault" as const,
              id: m.id,
              credentialId: m.credentialId,
              publicKey: m.publicKey,
              counter: m.counter ?? 0,
              prfSalt: m.prfSalt,
              wrappedDek: m.wrappedDek,
            },
          ]
        : [],
    );
    const login = (mfa?.store.passkeys(userId) ?? []).map((p) => ({ kind: "login" as const, ...p, prfSalt: null, wrappedDek: null }));
    return [...vault, ...login];
  }

  /** The owner of a credential, whoever it belongs to (discoverable login). Vault passkeys first, then login passkeys. */
  async function passkeyOwner(credentialId: string) {
    const [vaultMethod] = await db
      .select()
      .from(vaultUnlockMethod)
      .where(and(eq(vaultUnlockMethod.credentialId, credentialId), eq(vaultUnlockMethod.method, "passkey")));
    if (vaultMethod?.credentialId && vaultMethod.publicKey) {
      return {
        kind: "vault" as const,
        userId: vaultMethod.userId,
        id: vaultMethod.id,
        credentialId: vaultMethod.credentialId,
        publicKey: vaultMethod.publicKey,
        counter: vaultMethod.counter ?? 0,
        wrappedDek: vaultMethod.wrappedDek,
      };
    }
    const loginPasskey = mfa?.store.passkeyByCredentialId(credentialId);
    return loginPasskey ? { kind: "login" as const, ...loginPasskey, wrappedDek: null } : undefined;
  }

  /**
   * After a passkey login, the same tap unlocks the vault when the passkey can:
   * a vault passkey whose PRF output unwraps its DEK. A wrong output only leaves
   * the vault locked — the login stands.
   */
  async function tryUnlockVaultPasskey(request: FastifyRequest, userId: number, wrappedDek: Buffer | null, prfOutput: string | undefined): Promise<boolean> {
    if (!wrappedDek || !prfOutput || !sessionCache) return false;
    try {
      const dek = unlockWithPasskey(Buffer.from(prfOutput, "base64url"), wrappedDek);
      sessionCacheInternals(sessionCache).cacheSession(typedSession(request).get("id")!, userId, dek);
      audit(request, "vault.unlock", "ok", { userId, detail: "passkey" });
      return true;
    } catch {
      audit(request, "vault.unlock", "failed", { userId, detail: "passkey" });
      return false;
    }
  }

  return async function authRoutes(app: FastifyInstance) {
    app.setErrorHandler(routeErrorHandler);
    if (config.webOrigins) app.addHook("onRequest", crossSiteGuard(config.webOrigins));
    logError = (error) => app.log.error({ err: error }, "vault-service: onSecurityEvent failed");

    if (mfa) await app.register(mfa.routes, { prefix: "/mfa" });

    app.get("/status", async (request) => {
      if (mode === "none") return { mode, authenticated: true };
      const session = typedSession(request);
      const status = sessionStatus(db, session);
      if (status === "ended") session.delete();
      // Password done, second factor still to come (or to set up).
      const step = status === "anonymous" ? mfa?.pending(session)?.stage : undefined;
      const who =
        status === "ok"
          ? db
              .select({ email: user.email, emailVerifiedAt: user.emailVerifiedAt })
              .from(user)
              .where(eq(user.id, Number(session.get("authUserId"))))
              .get()
          : undefined;
      return {
        mode,
        authenticated: status === "ok",
        passwordMinLength: resolvedMinLength(config.passwordPolicy),
        // So the login page can offer "Create an account".
        ...(mode === "single" && config.signup !== "closed" ? { signup: "open" as const } : {}),
        ...(step ? { mfa: step } : {}),
        ...(status === "ok" && session.get("mustChangePassword") === "1" ? { mustChangePassword: true } : {}),
        ...(who ? { email: who.email, emailVerified: who.emailVerifiedAt !== null } : {}),
      };
    });

    /**
     * The account this browser is remembered for (the known-device cookie),
     * so the login page can offer its passkey: its name, and whether it has
     * a passkey. Nothing for no cookie or a disabled account.
     */
    app.get("/remembered", async (request) => {
      if (mode !== "single" || !config.passkeyLogin) return { remembered: false };
      const found = devices.remembered(request);
      if (!found) return { remembered: false };
      const [row] = await db
        .select({ displayName: user.displayName, disabledAt: user.disabledAt, devicesEpoch: user.devicesEpoch })
        .from(user)
        .where(eq(user.id, found.userId));
      if (!row || row.disabledAt || row.devicesEpoch !== found.epoch) return { remembered: false };
      return { remembered: true, name: row.displayName, passkey: (await loginPasskeys(found.userId)).length > 0 };
    });

    /** "Not you?": this browser stops being remembered (and stops counting as a known device). */
    app.post("/forget", async (request, reply) => {
      devices.clear(request, reply);
      unsetSessionKeys(typedSession(request), [...PASSKEY_LOGIN_KEYS, ...PASSKEY_DISCOVER_KEYS]);
      return { status: "forgotten" };
    });

    /** Starts a passkey login for the remembered account: its passkeys, each vault passkey's PRF salt. */
    app.post("/passkey/options", async (request, reply) => {
      if (mode !== "single" || !config.passkeyLogin) return reply.code(404).send({ error: "passkey login is not enabled" });
      const found = devices.remembered(request);
      if (!found || found.epoch !== devicesEpochOf(found.userId)) return reply.code(404).send({ error: "no remembered account" });
      const wait = perDevice.blockedFor(found.deviceId);
      if (wait > 0) {
        audit(request, "login.passkey", "blocked", { userId: found.userId });
        return reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
      }
      const passkeys = await loginPasskeys(found.userId);
      if (passkeys.length === 0) return reply.code(404).send({ error: "no passkey set up" });
      const challenge = await createPasskeyAuthenticationChallenge(
        config.passkeyLogin.webauthn,
        passkeys.map((p) => ({ credentialId: p.credentialId, prfSalt: p.prfSalt })),
        { userVerification: "required" },
      );
      const session = typedSession(request);
      session.set("passkeyLoginChallenge", challenge.challenge);
      session.set("passkeyLoginUser", String(found.userId));
      session.set("passkeyLoginAt", String(Date.now()));
      return { options: challenge.options, prfSaltByCredentialId: challenge.prfSaltByCredentialId };
    });

    /** Finishes a passkey login: logged in, and the vault unlocked when it was a vault passkey with its PRF output. */
    app.post("/passkey", async (request, reply) => {
      if (mode !== "single" || !config.passkeyLogin) return reply.code(404).send({ error: "passkey login is not enabled" });
      const { response, prfOutput } = passkeyLoginBodySchema.parse(request.body);
      const session = typedSession(request);
      const challenge = session.get("passkeyLoginChallenge");
      const userId = Number(session.get("passkeyLoginUser"));
      const fresh = Date.now() - Number(session.get("passkeyLoginAt") ?? 0) < PASSKEY_LOGIN_MS;
      unsetSessionKeys(session, PASSKEY_LOGIN_KEYS); // one try per challenge
      const found = devices.remembered(request);
      // The cookie must still name the account the challenge was made for ("Not you?" in another tab),
      // at its current device epoch (a password rotation since issuance forgets this browser).
      if (!challenge || !fresh || !found || found.userId !== userId || found.epoch !== devicesEpochOf(userId))
        return reply.code(400).send({ error: "start the passkey login again" });
      const wait = perDevice.blockedFor(found.deviceId);
      if (wait > 0) {
        audit(request, "login.passkey", "blocked", { userId });
        return reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
      }
      const failed = (why: string) => {
        perDevice.fail(found.deviceId);
        audit(request, "login.passkey", "failed", { userId, detail: why });
        return reply.code(401).send({ error: "passkey login failed" });
      };

      const passkey = (await loginPasskeys(userId)).find((p) => p.credentialId === response.id);
      if (!passkey) return failed("unknown passkey");
      let newCounter: number;
      try {
        ({ newCounter } = await verifyPasskeyAuthentication(config.passkeyLogin.webauthn, response, challenge, {
          id: passkey.credentialId,
          publicKey: new Uint8Array(passkey.publicKey),
          counter: passkey.counter,
        }));
      } catch {
        return failed("verification failed");
      }
      // A counter that didn't go up means a cloned authenticator, except 0 -> 0 (synced passkeys don't count).
      if (!(newCounter > passkey.counter || (newCounter === 0 && passkey.counter === 0))) return failed("counter did not increase");
      if (await isDisabled(userId)) {
        audit(request, "login.passkey", "refused", { userId, detail: "account disabled" });
        return reply.code(403).send({ error: "account disabled" });
      }

      // Claim the counter atomically: a racing clone with the same assertion loses here.
      const claimed =
        passkey.kind === "vault"
          ? db
              .update(vaultUnlockMethod)
              .set({ counter: newCounter, lastUsedAt: new Date() })
              .where(and(eq(vaultUnlockMethod.id, passkey.id), eq(vaultUnlockMethod.counter, passkey.counter)))
              .returning({ id: vaultUnlockMethod.id })
              .all().length > 0
          : mfa!.store.passkeyUsed(passkey.id, newCounter, passkey.counter);
      if (!claimed) return failed("counter did not increase");
      perDevice.clear(found.deviceId);
      await completeLogin(request, reply, userId, false, "local", undefined, "passkey", true);

      const unlocked = passkey.kind === "vault" ? await tryUnlockVaultPasskey(request, userId, passkey.wrappedDek, prfOutput) : false;
      return { status: "logged_in", unlocked };
    });

    /**
     * Usernameless login: no account is picked beforehand — the authenticator offers
     * its discoverable passkeys and the assertion's credential id names the account.
     * No known-device cookie is needed (or consulted), so this works on a new device.
     * Without knowing the credential beforehand the client can't evaluate PRF salts,
     * so this logs in without unlocking; the vault passkey unlock follows as usual.
     */
    app.post("/passkey/discoverable/options", async (request, reply) => {
      if (mode !== "single" || !config.passkeyLogin) return reply.code(404).send({ error: "passkey login is not enabled" });
      const wait = discoverableFailures.blockedFor(ipBucket(request.ip));
      if (wait > 0) {
        audit(request, "login.passkey", "blocked", { detail: "discoverable" });
        return reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
      }
      const challenge = await createPasskeyAuthenticationChallenge(config.passkeyLogin.webauthn, [], { userVerification: "required" });
      const session = typedSession(request);
      session.set("passkeyDiscoverChallenge", challenge.challenge);
      session.set("passkeyDiscoverAt", String(Date.now()));
      return { options: challenge.options };
    });

    app.post("/passkey/discoverable", async (request, reply) => {
      if (mode !== "single" || !config.passkeyLogin) return reply.code(404).send({ error: "passkey login is not enabled" });
      const { response, prfOutput } = passkeyLoginBodySchema.parse(request.body);
      const session = typedSession(request);
      const challenge = session.get("passkeyDiscoverChallenge");
      const fresh = Date.now() - Number(session.get("passkeyDiscoverAt") ?? 0) < PASSKEY_LOGIN_MS;
      unsetSessionKeys(session, PASSKEY_DISCOVER_KEYS); // one try per challenge
      if (!challenge || !fresh) return reply.code(400).send({ error: "start the passkey login again" });
      const wait = discoverableFailures.blockedFor(ipBucket(request.ip));
      if (wait > 0) {
        audit(request, "login.passkey", "blocked", { detail: "discoverable" });
        return reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
      }
      const failed = (why: string, userId?: number) => {
        discoverableFailures.fail(ipBucket(request.ip));
        audit(request, "login.passkey", "failed", { ...(userId !== undefined ? { userId } : {}), detail: why });
        return reply.code(401).send({ error: "passkey login failed" });
      };

      const owner = await passkeyOwner(response.id);
      if (!owner) return failed("unknown passkey (discoverable)");
      let newCounter: number;
      try {
        ({ newCounter } = await verifyPasskeyAuthentication(config.passkeyLogin.webauthn, response, challenge, {
          id: owner.credentialId,
          publicKey: new Uint8Array(owner.publicKey),
          counter: owner.counter,
        }));
      } catch {
        return failed("verification failed (discoverable)", owner.userId);
      }
      // A counter that didn't go up means a cloned authenticator, except 0 -> 0 (synced passkeys don't count).
      if (!(newCounter > owner.counter || (newCounter === 0 && owner.counter === 0))) return failed("counter did not increase (discoverable)", owner.userId);
      if (await isDisabled(owner.userId)) {
        audit(request, "login.passkey", "refused", { userId: owner.userId, detail: "account disabled" });
        return reply.code(403).send({ error: "account disabled" });
      }

      const claimed =
        owner.kind === "vault"
          ? db
              .update(vaultUnlockMethod)
              .set({ counter: newCounter, lastUsedAt: new Date() })
              .where(and(eq(vaultUnlockMethod.id, owner.id), eq(vaultUnlockMethod.counter, owner.counter)))
              .returning({ id: vaultUnlockMethod.id })
              .all().length > 0
          : mfa!.store.passkeyUsed(owner.id, newCounter, owner.counter);
      if (!claimed) return failed("counter did not increase (discoverable)", owner.userId);
      discoverableFailures.clear(ipBucket(request.ip));
      await completeLogin(request, reply, owner.userId, false, "local", undefined, "passkey-discoverable", true);

      const unlocked = owner.kind === "vault" ? await tryUnlockVaultPasskey(request, owner.userId, owner.wrappedDek, prfOutput) : false;
      return { status: "logged_in", unlocked };
    });

    app.post("/login", async (request, reply) => {
      if (mode !== "single") {
        reply.code(404).send({ error: 'auth mode is not "single"' });
        return;
      }

      const { email, password, create, name } = loginBodySchema.parse(request.body);
      const accountKey = email.toLowerCase();
      const ipKey = ipBucket(request.ip);
      const pairKey = `${accountKey} ${ipKey}`;
      // Any case: people type their address however they like.
      const [existingUser] = await db
        .select()
        .from(user)
        .where(sql`lower(${user.email}) = ${accountKey}`)
        .limit(1);
      // A browser this account logged in from before has its own count, untouched by guessing elsewhere.
      const device = existingUser ? devices.read(request, existingUser.id, existingUser.devicesEpoch) : undefined;
      const wait = device
        ? perDevice.blockedFor(device)
        : Math.max(perAccountIp.blockedFor(pairKey), perAccount.blockedFor(accountKey), perIp.blockedFor(ipKey));
      if (wait > 0) {
        audit(request, "login.password", "blocked", { email: accountKey, userId: existingUser?.id });
        reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
        return;
      }
      // Reserve the attempt *before* the expensive verify: counting only failures
      // afterwards lets a parallel burst of guesses all pass blockedFor before the
      // first failure lands (budget = concurrency, not the cap). The reserved
      // bucket is the one success clears (pair/device), so sequential semantics
      // are unchanged; the global buckets still count failures only, below.
      if (device) perDevice.fail(device);
      else perAccountIp.fail(pairKey);
      const failed = (why: string) => {
        audit(request, "login.password", "failed", { email: accountKey, userId: existingUser?.id, detail: why });
        if (!device) {
          perAccount.fail(accountKey);
          perIp.fail(ipKey);
        }
        reply.code(401).send({ error: "wrong email or password" });
      };

      // First login for this email bootstraps it - mirrors routes/vault.ts's
      // "first unlock creates the vault" shape, one level up the stack.
      if (!existingUser) {
        // Same answer and timing as a wrong password, so closed signup doesn't reveal which emails exist.
        if (create === false || !(await signupOpen(email, true))) {
          await burnPasswordCheck(password);
          return failed("no such account");
        }
        if (signupCreations.blockedFor(ipBucket(request.ip)) > 0) {
          await burnPasswordCheck(password);
          return failed("no such account");
        }
        signupCreations.fail(ipBucket(request.ip));
        const problem = await passwordPolicyProblem(password, config.passwordPolicy, "password");
        if (problem) {
          // Same work and counting as a wrong password, so the 400-vs-401 shape is
          // the only oracle left (rate-limited by the creation cap above).
          await burnPasswordCheck(password);
          if (!device) {
            perAccount.fail(accountKey);
            perIp.fail(ipKey);
          }
          reply.code(400).send({ error: problem });
          return;
        }
        const passwordHash = await hashPassword(password);
        // Transactional recheck: signupOpen ran before the slow hash, so a concurrent
        // first login could otherwise also create (two "first" accounts under closed signup).
        let createdUser: typeof user.$inferSelect;
        try {
          createdUser = db.transaction((tx) => {
            if (config.signup === "closed") {
              const anyUser = tx.select({ id: user.id }).from(user).limit(1).all().length > 0;
              if (anyUser || (bootstrapEmail !== undefined && normalizeEmail(email) !== bootstrapEmail)) throw new Error("signup race lost");
            }
            const [created] = tx
              .insert(user)
              .values({ displayName: name ?? nameFromEmail(email), email: normalizeEmail(email), createdAt: new Date() })
              .returning()
              .all();
            if (!created) throw new Error("user insert returned no row");
            tx.insert(userIdentity).values({ userId: created.id, provider: "local", passwordHash }).run();
            return created;
          });
        } catch {
          return failed("no such account");
        }
        perAccountIp.clear(pairKey); // the reserved attempt succeeded (as a signup)

        // The address is only what the person typed; offer to prove it owns it.
        await issueAndDeliver(request, "verify", createdUser.id, normalizeEmail(email));

        return passwordAccepted(request, reply, createdUser.id, true);
      }

      const [identity] = await db
        .select()
        .from(userIdentity)
        .where(and(eq(userIdentity.userId, existingUser.id), eq(userIdentity.provider, "local")));

      if (!identity?.passwordHash) {
        await burnPasswordCheck(password);
        return failed("no password login");
      }
      // Stamped before the verify: a rotation during the Argon2 window sets
      // sessionsValidAfter after this instant (and swaps the hash) — both are
      // rechecked below, so the in-flight login loses instead of outrunning it.
      const provedAt = Date.now();
      if (!(await verifyPasswordHash(identity.passwordHash, password))) return failed("wrong password");
      // Disabled is not reported here: the isDisabled branch below answers it by name.
      if (!passwordStillCurrent(existingUser.id, identity.id, identity.passwordHash, provedAt, false)) {
        audit(request, "login.password", "refused", { email: accountKey, userId: existingUser.id, detail: "changed during login" });
        reply.code(403).send({ error: "session ended - log in again" });
        return;
      }
      // A hash made below today's parameters is upgraded now that the password proved itself.
      // Conditional on the hash just verified: never overwrite a rotation that landed since.
      if (needsRehash(identity.passwordHash)) {
        const upgraded = await hashPassword(password);
        const changed = db
          .update(userIdentity)
          .set({ passwordHash: upgraded })
          .where(and(eq(userIdentity.id, identity.id), eq(userIdentity.passwordHash, identity.passwordHash)))
          .returning({ id: userIdentity.id })
          .all();
        if (changed.length === 0) {
          audit(request, "login.password", "refused", { email: accountKey, userId: existingUser.id, detail: "changed during login" });
          reply.code(403).send({ error: "session ended - log in again" });
          return;
        }
      }
      // Only this address's (or browser's) count: guessing from elsewhere keeps counting against the account.
      if (device) perDevice.clear(device);
      else perAccountIp.clear(pairKey);

      if (await isDisabled(existingUser.id)) {
        audit(request, "login.password", "refused", { email: accountKey, userId: existingUser.id, detail: "account disabled" });
        reply.code(403).send({ error: "account disabled" });
        return;
      }
      return passwordAccepted(request, reply, existingUser.id, false, "local", provedAt);
    });

    /** Changes the caller's own login password (single mode). Not the vault passphrase - that's `PUT /vault/methods/password`. */
    app.post("/password", async (request, reply) => {
      if (mode !== "single") {
        reply.code(404).send({ error: 'auth mode is not "single"' });
        return;
      }
      const session = typedSession(request);
      const authUserId = session.get("authUserId");
      // Outside requireAuth, so the same checks here: a disabled account's or logged-out session's cookie can't.
      if (authUserId === undefined || sessionStatus(db, session) !== "ok") {
        if (authUserId !== undefined) session.delete();
        reply.code(401).send({ error: "login required" });
        return;
      }
      const userId = Number(authUserId);
      const sessionId = session.get("id") ?? "";
      if (config.authorize && !(await config.authorize({ userId, sessionId }, "auth:changePassword"))) {
        reply.code(403).send({ error: "not allowed: auth:changePassword" });
        return;
      }
      const { currentPassword, newPassword } = changePasswordBodySchema.parse(request.body);
      const wait = reauthFailures.blockedFor(String(userId));
      if (wait > 0) {
        audit(request, "password.change", "blocked", { userId });
        reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
        return;
      }
      const [identity] = await db
        .select()
        .from(userIdentity)
        .where(and(eq(userIdentity.userId, userId), eq(userIdentity.provider, "local")));
      // Reserve before verifying (cleared on success below), as at login.
      reauthFailures.fail(String(userId));
      const provedAt = Date.now();
      if (!identity?.passwordHash || !(await verifyPasswordHash(identity.passwordHash, currentPassword))) {
        audit(request, "password.change", "failed", { userId, detail: "wrong current password" });
        reply.code(401).send({ error: "wrong password" });
        return;
      }
      // A rotation landing during the verify wins: proving the old password must not set the next one.
      if (!passwordStillCurrent(userId, identity.id, identity.passwordHash, provedAt) || sessionStatus(db, session) !== "ok") {
        audit(request, "password.change", "refused", { userId, detail: "changed during change" });
        reply.code(403).send({ error: "session ended - log in again" });
        return;
      }
      reauthFailures.clear(String(userId));
      const problem = await passwordPolicyProblem(newPassword, config.passwordPolicy, "password");
      if (problem) {
        reply.code(400).send({ error: problem });
        return;
      }
      await db
        .update(userIdentity)
        .set({ passwordHash: await hashPassword(newPassword), mustChangePassword: false })
        .where(eq(userIdentity.id, identity.id));
      unsetSessionKeys(session, ["mustChangePassword"]);
      // Whoever else is logged in with the old password is out; this session carries on. Tokens minted
      // under the old password die with it — a token is a login, and this login just rotated.
      endOtherSessions(db, session, userId);
      db.update(user)
        .set({ devicesEpoch: sql`${user.devicesEpoch} + 1` })
        .where(eq(user.id, userId))
        .run();
      apiTokens.revokeAll(userId);
      emailTokens.revokeAll(userId);
      sessionCache?.dropUser(userId, sessionId);
      notify({ userId, kind: "password-changed" });
      audit(request, "password.change", "ok", { userId });
      return { status: "changed" };
    });

    // --- email links: password reset, verification, email change (single mode) --------
    // A reset link proves control of the mailbox, so it may set a new *login*
    // password. It never touches the vault passphrase: whoever lost that still
    // needs their recovery key, by design.

    /** Always answers the same (when enabled), so it doesn't reveal which emails have an account. */
    app.post("/password-reset/request", async (request, reply) => {
      if (mode !== "single" || !config.emailTokens) return reply.code(404).send({ error: "password reset is not enabled" });
      const { email } = resetRequestBodySchema.parse(request.body);
      const accountKey = email.toLowerCase();
      const key = `${accountKey} ${ipBucket(request.ip)}`;
      const wait = resetRequests.blockedFor(key);
      if (wait > 0) {
        audit(request, "password.reset", "blocked", { email: accountKey });
        return reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
      }
      resetRequests.fail(key);
      const [existingUser] = await db
        .select()
        .from(user)
        .where(sql`lower(${user.email}) = ${accountKey}`)
        .limit(1);
      let userId: number | undefined;
      if (existingUser && !existingUser.disabledAt) {
        const [identity] = await db
          .select()
          .from(userIdentity)
          .where(and(eq(userIdentity.userId, existingUser.id), eq(userIdentity.provider, "local")));
        if (identity?.passwordHash) {
          if (accountMail.blockedFor(String(existingUser.id)) > 0) {
            audit(request, "password.reset", "blocked", { email: accountKey, userId: existingUser.id, detail: "mail cap" });
          } else {
            accountMail.fail(String(existingUser.id));
            userId = existingUser.id;
            await issueAndDeliver(request, "reset", existingUser.id, existingUser.email);
          }
        }
      }
      audit(request, "password.reset", "ok", { email: accountKey, ...(userId !== undefined ? { userId } : {}), detail: "requested" });
      return { status: "ok" };
    });

    app.post("/password-reset/confirm", async (request, reply) => {
      if (mode !== "single" || !config.emailTokens) return reply.code(404).send({ error: "password reset is not enabled" });
      const { token, password } = resetConfirmBodySchema.parse(request.body);
      const found = openEmailToken(request, reply, token, "reset", "password.reset");
      if (!found) return;
      const [identity] = await db
        .select()
        .from(userIdentity)
        .where(and(eq(userIdentity.userId, found.userId), eq(userIdentity.provider, "local")));
      const [owner] = await db.select({ disabledAt: user.disabledAt }).from(user).where(eq(user.id, found.userId));
      if (!identity?.passwordHash || !owner || owner.disabledAt) {
        reply.code(404).send({ error: "this link has expired or was already used - ask for a new one" });
        return;
      }
      // Checked before consuming: a refused password leaves the link usable for a better one.
      const problem = await passwordPolicyProblem(password, config.passwordPolicy, "password");
      if (problem) {
        reply.code(400).send({ error: problem });
        return;
      }
      // Used up first, atomically: two requests racing with the same link can't both set a password.
      if (!emailTokens.consume(found.id)) return reply.code(404).send({ error: "this link has expired or was already used - ask for a new one" });
      const newHash = await hashPassword(password);
      // The account may have been disabled during the hash: recheck before applying.
      const [stillOwner] = await db.select({ disabledAt: user.disabledAt }).from(user).where(eq(user.id, found.userId));
      if (!stillOwner || stillOwner.disabledAt) return reply.code(404).send({ error: "this link has expired or was already used - ask for a new one" });
      await db.update(userIdentity).set({ passwordHash: newHash, mustChangePassword: false }).where(eq(userIdentity.id, identity.id));
      // Whoever was logged in with the old password is out, vaults locking too.
      db.update(user)
        .set({ sessionsValidAfter: new Date(), devicesEpoch: sql`${user.devicesEpoch} + 1` })
        .where(eq(user.id, found.userId))
        .run();
      sessionCache?.dropUser(found.userId);
      emailTokens.revokeAll(found.userId);
      apiTokens.revokeAll(found.userId);
      notify({ userId: found.userId, kind: "password-changed" });
      audit(request, "password.reset", "ok", { userId: found.userId });
      return { status: "changed" };
    });

    /**
     * Passwordless sign-in link (the portal pattern, generalised): the link
     * proves the mailbox, which stands in for the password — never for a
     * second factor: accounts with (or required to have) one still go through
     * the second step, and the login lands on a locked vault as any login does.
     * The request answers the same either way, so it reveals nothing about
     * which emails have accounts.
     */
    app.post("/email-login/request", async (request, reply) => {
      if (mode !== "single" || !config.emailTokens) return reply.code(404).send({ error: "email login is not enabled" });
      const { email } = resetRequestBodySchema.parse(request.body);
      const accountKey = email.toLowerCase();
      const key = `${accountKey} ${ipBucket(request.ip)}`;
      const wait = loginLinkRequests.blockedFor(key);
      if (wait > 0) {
        audit(request, "email.login", "blocked", { email: accountKey });
        return reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
      }
      loginLinkRequests.fail(key);
      const [existingUser] = await db
        .select()
        .from(user)
        .where(sql`lower(${user.email}) = ${accountKey}`)
        .limit(1);
      let userId: number | undefined;
      if (existingUser && !existingUser.disabledAt) {
        const [identity] = await db
          .select()
          .from(userIdentity)
          .where(and(eq(userIdentity.userId, existingUser.id), eq(userIdentity.provider, "local")));
        if (identity?.passwordHash) {
          if (accountMail.blockedFor(String(existingUser.id)) > 0) {
            audit(request, "email.login", "blocked", { email: accountKey, userId: existingUser.id, detail: "mail cap" });
          } else {
            accountMail.fail(String(existingUser.id));
            userId = existingUser.id;
            await issueAndDeliver(request, "login", existingUser.id, existingUser.email);
          }
        }
      }
      audit(request, "email.login", "ok", { email: accountKey, ...(userId !== undefined ? { userId } : {}), detail: "requested" });
      return { status: "ok" };
    });

    app.post("/email-login/confirm", async (request, reply) => {
      if (mode !== "single" || !config.emailTokens) return reply.code(404).send({ error: "email login is not enabled" });
      const { token } = z.object({ token: z.string().min(1) }).parse(request.body);
      const found = openEmailToken(request, reply, token, "login", "email.login");
      if (!found) return;
      const [identity] = await db
        .select()
        .from(userIdentity)
        .where(and(eq(userIdentity.userId, found.userId), eq(userIdentity.provider, "local")));
      const [owner] = await db.select({ disabledAt: user.disabledAt }).from(user).where(eq(user.id, found.userId));
      if (!identity?.passwordHash || !owner || owner.disabledAt) {
        reply.code(404).send({ error: "this link has expired or was already used - ask for a new one" });
        return;
      }
      // Used up first, atomically: two requests racing with the same link can't both log in.
      if (!emailTokens.consume(found.id)) return reply.code(404).send({ error: "this link has expired or was already used - ask for a new one" });
      audit(request, "email.login", "ok", { userId: found.userId });
      return passwordAccepted(request, reply, found.userId, false, "email-link", Date.now());
    });

    /** Sends a verification link to the logged-in person's own address. */
    app.post("/email/verification/request", async (request, reply) => {
      if (mode !== "single" || !config.emailTokens) return reply.code(404).send({ error: "email verification is not enabled" });
      const userId = requireLoggedIn(request, reply);
      if (userId === undefined) return;
      const [row] = await db.select({ email: user.email }).from(user).where(eq(user.id, userId));
      if (row && accountMail.blockedFor(String(userId)) > 0) {
        audit(request, "email.verify", "blocked", { userId, detail: "mail cap" });
        return reply.code(429).header("retry-after", 3600).send({ error: "too many emails; try again later" });
      }
      if (row) {
        accountMail.fail(String(userId));
        await issueAndDeliver(request, "verify", userId, row.email);
      }
      audit(request, "email.verify", "ok", { userId, detail: "requested" });
      return { status: "ok" };
    });

    app.post("/email/verification/confirm", async (request, reply) => {
      if (mode !== "single" || !config.emailTokens) return reply.code(404).send({ error: "email verification is not enabled" });
      const { token } = tokenBodySchema.parse(request.body);
      const found = openEmailToken(request, reply, token, "verify", "email.verify");
      if (!found) return;
      const [owner] = await db.select({ disabledAt: user.disabledAt }).from(user).where(eq(user.id, found.userId));
      if (!owner || owner.disabledAt) return reply.code(404).send({ error: "this link has expired or was already used - ask for a new one" });
      if (!emailTokens.consume(found.id)) return reply.code(404).send({ error: "this link has expired or was already used - ask for a new one" });
      db.update(user).set({ emailVerifiedAt: new Date() }).where(eq(user.id, found.userId)).run();
      notify({ userId: found.userId, kind: "email-verified" });
      audit(request, "email.verify", "ok", { userId: found.userId });
      return { status: "verified" };
    });

    /** Starts an email change: reauth with the login password, then the link goes to the new address. */
    app.post("/email/change/request", async (request, reply) => {
      if (mode !== "single" || !config.emailTokens) return reply.code(404).send({ error: "email change is not enabled" });
      const userId = requireLoggedIn(request, reply);
      if (userId === undefined) return;
      const session = typedSession(request);
      if (config.authorize && !(await config.authorize({ userId, sessionId: session.get("id") ?? "" }, "auth:changeEmail"))) {
        return reply.code(403).send({ error: "not allowed: auth:changeEmail" });
      }
      const { newEmail, currentPassword } = emailChangeRequestBodySchema.parse(request.body);
      const wait = reauthFailures.blockedFor(String(userId));
      if (wait > 0) {
        audit(request, "reauth", "blocked", { userId });
        return reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
      }
      const [identity] = await db
        .select()
        .from(userIdentity)
        .where(and(eq(userIdentity.userId, userId), eq(userIdentity.provider, "local")));
      reauthFailures.fail(String(userId));
      const provedAt = Date.now();
      if (!identity?.passwordHash || !(await verifyPasswordHash(identity.passwordHash, currentPassword))) {
        audit(request, "reauth", "failed", { userId, detail: "wrong current password" });
        return reply.code(401).send({ error: "wrong password" });
      }
      if (!passwordStillCurrent(userId, identity.id, identity.passwordHash, provedAt) || sessionStatus(db, session) !== "ok") {
        audit(request, "reauth", "refused", { userId, detail: "changed during reauth" });
        reply.code(403).send({ error: "session ended - log in again" });
        return;
      }
      reauthFailures.clear(String(userId));
      const [row] = await db.select().from(user).where(eq(user.id, userId));
      const newKey = newEmail.toLowerCase();
      if (row && newKey === row.email.toLowerCase()) return reply.code(400).send({ error: "that's your current email" });
      const [taken] = await db
        .select({ id: user.id })
        .from(user)
        .where(sql`lower(${user.email}) = ${newKey}`)
        .limit(1);
      if (taken && taken.id !== userId) {
        // Same answer as success (the taken-ness is audit-only): a 409 here would
        // let any logged-in user probe which addresses have accounts.
        audit(request, "email.change", "ok", { userId, detail: "taken" });
        return { status: "ok" };
      }
      if (accountMail.blockedFor(String(userId)) > 0 || targetMail.blockedFor(normalizeEmail(newEmail)) > 0) {
        audit(request, "email.change", "blocked", { userId, detail: "mail cap" });
        return { status: "ok" };
      }
      accountMail.fail(String(userId));
      targetMail.fail(normalizeEmail(newEmail));
      await issueAndDeliver(request, "change-email", userId, normalizeEmail(newEmail), normalizeEmail(newEmail));
      audit(request, "email.change", "ok", { userId, detail: "requested" });
      return { status: "ok" };
    });

    /** The link to the new address moves the account there (and proves it owns it). Other sessions end. */
    app.post("/email/change/confirm", async (request, reply) => {
      if (mode !== "single" || !config.emailTokens) return reply.code(404).send({ error: "email change is not enabled" });
      const { token } = tokenBodySchema.parse(request.body);
      const found = openEmailToken(request, reply, token, "change-email", "email.change");
      if (!found || !found.newEmail) return;
      const [owner] = await db.select({ disabledAt: user.disabledAt }).from(user).where(eq(user.id, found.userId));
      if (!owner || owner.disabledAt) return reply.code(404).send({ error: "this link has expired or was already used - ask for a new one" });
      if (!emailTokens.consume(found.id)) return reply.code(404).send({ error: "this link has expired or was already used - ask for a new one" });
      const newKey = found.newEmail.toLowerCase();
      const [taken] = await db
        .select({ id: user.id })
        .from(user)
        .where(sql`lower(${user.email}) = ${newKey}`)
        .limit(1);
      if (taken && taken.id !== found.userId) return reply.code(409).send({ error: "an account with that email already exists" });
      db.update(user)
        .set({ email: normalizeEmail(found.newEmail), emailVerifiedAt: new Date() })
        .where(eq(user.id, found.userId))
        .run();
      const session = typedSession(request);
      const ownSession = session.get("authUserId") === String(found.userId);
      endOtherSessions(db, session, found.userId);
      sessionCache?.dropUser(found.userId, ownSession ? (session.get("id") ?? "") : undefined);
      emailTokens.revokeAll(found.userId);
      notify({ userId: found.userId, kind: "email-changed" });
      audit(request, "email.change", "ok", { userId: found.userId });
      return { status: "changed" };
    });

    /** Sends the browser to the IdP. State, nonce and PKCE verifier wait in the encrypted session cookie until the callback. */
    async function redirectToIdp(request: FastifyRequest, reply: FastifyReply, provider: OidcConfig) {
      const oidcClient = await getOidcClient(provider);
      const { url, state, nonce, codeVerifier } = await buildAuthorizationRequest(oidcClient, provider);
      const session = typedSession(request);
      session.set("oidcState", state);
      session.set("oidcNonce", nonce);
      session.set("oidcCodeVerifier", codeVerifier);
      session.set("oidcProvider", oidcProviderId(provider));
      session.set("oidcAt", String(Date.now()));
      return reply.redirect(url);
    }

    /** The configured providers, for a login screen that offers a choice. */
    app.get("/oidc/providers", async (request, reply) => {
      if (mode !== "oidc" || oidcConfigs.length === 0) {
        reply.code(404).send({ error: 'auth mode is not "oidc"' });
        return;
      }
      return { providers: oidcConfigs.map((c) => ({ id: oidcProviderId(c), label: c.label ?? oidcProviderId(c) })) };
    });

    const startOidcLogin = async (request: FastifyRequest, reply: FastifyReply, providerId: string | undefined) => {
      if (mode !== "oidc" || oidcConfigs.length === 0) {
        reply.code(404).send({ error: 'auth mode is not "oidc"' });
        return;
      }
      const provider = oidcProvider(providerId);
      if (!provider) {
        reply.code(400).send({ error: "unknown identity provider" });
        return;
      }
      // A plain login isn't an invite, even if this browser opened one earlier.
      unsetSessionKeys(typedSession(request), ["inviteToken"]);
      return redirectToIdp(request, reply, provider);
    };
    app.get<{ Querystring: { provider?: string } }>("/oidc/login", async (request, reply) => startOidcLogin(request, reply, request.query.provider));
    // POST initiation (a form) can't be triggered cross-site by a link the way GET can;
    // the UI uses this. GET remains for API clients and direct links (documented residual).
    app.post<{ Body: { provider?: string } }>("/oidc/login", async (request, reply) =>
      startOidcLogin(request, reply, request.body?.provider ?? new URL(request.url, "http://localhost").searchParams.get("provider") ?? undefined),
    );

    // --- invites ---------------------------------------------------------------

    /** The open invite behind a link, counting misses per address. */
    const openInvite = (request: FastifyRequest, reply: FastifyReply, token: string) => {
      const wait = inviteMisses.blockedFor(ipBucket(request.ip));
      if (wait > 0) {
        audit(request, "invite.open", "blocked");
        reply.code(429).header("retry-after", wait).send({ error: "too many attempts; try again later" });
        return undefined;
      }
      const invite = invites.find(token);
      if (!invite) {
        audit(request, "invite.open", "failed");
        inviteMisses.fail(ipBucket(request.ip));
        reply.code(404).send({ error: "this invite link has expired or was already used - ask for a new one" });
        return undefined;
      }
      return invite;
    };

    /** What the invite page shows before the person acts. */
    app.get<{ Params: { token: string } }>("/invites/:token", async (request, reply) => {
      const invite = openInvite(request, reply, request.params.token);
      if (!invite) return;
      const row = db
        .select({ email: user.email, displayName: user.displayName, disabledAt: user.disabledAt })
        .from(user)
        .where(eq(user.id, invite.userId))
        .get();
      if (!row || row.disabledAt) return reply.code(404).send({ error: "this invite link has expired or was already used - ask for a new one" });
      return { mode, email: row.email, displayName: row.displayName, expiresAt: invite.expiresAt.toISOString() };
    });

    /** Single mode: the invited person picks their login password, then goes on like any login (two-step setup when required). */
    app.post<{ Params: { token: string } }>("/invites/:token/accept", async (request, reply) => {
      if (mode !== "single") return reply.code(404).send({ error: 'auth mode is not "single"' });
      const { password } = acceptInviteBodySchema.parse(request.body);
      const invite = openInvite(request, reply, request.params.token);
      if (!invite) return;
      if (await isDisabled(invite.userId)) return reply.code(403).send({ error: "account disabled" });
      // Before consuming the invite: a refused password leaves the link usable for a better one.
      const problem = await passwordPolicyProblem(password, config.passwordPolicy, "password");
      if (problem) return reply.code(400).send({ error: problem });
      // Used up first, atomically — before the expensive hash, so a leaked link
      // buys one Argon2 run, not one per racing request.
      if (!invites.accept(invite.id)) return reply.code(404).send({ error: "this invite link has expired or was already used - ask for a new one" });
      const passwordHash = await hashPassword(password);
      if (await isDisabled(invite.userId)) return reply.code(403).send({ error: "account disabled" });
      const updated = db
        .update(userIdentity)
        .set({ passwordHash, mustChangePassword: false })
        .where(and(eq(userIdentity.userId, invite.userId), eq(userIdentity.provider, "local")))
        .returning({ id: userIdentity.id })
        .all();
      if (updated.length === 0) db.insert(userIdentity).values({ userId: invite.userId, provider: "local", passwordHash }).run();
      // A new password (a re-invite works as a reset): any login from before ends,
      // and remembered devices forget this browser (epoch bump, as on every rotation).
      db.update(user)
        .set({ sessionsValidAfter: new Date(), devicesEpoch: sql`${user.devicesEpoch} + 1` })
        .where(eq(user.id, invite.userId))
        .run();
      emailTokens.revokeAll(invite.userId);
      apiTokens.revokeAll(invite.userId);
      sessionCache?.dropUser(invite.userId);
      audit(request, "invite.accept", "ok", { userId: invite.userId });
      return passwordAccepted(request, reply, invite.userId, false, "local", Date.now());
    });

    /** OIDC: remembers the invite and sends the person to the IdP; the callback ties their login to the invited account. */
    app.get<{ Params: { token: string }; Querystring: { provider?: string } }>("/invites/:token/start", async (request, reply) => {
      if (mode !== "oidc" || oidcConfigs.length === 0) return reply.code(404).send({ error: 'auth mode is not "oidc"' });
      const provider = oidcProvider(request.query.provider);
      if (!provider) return reply.code(400).send({ error: "unknown identity provider" });
      const invite = openInvite(request, reply, request.params.token);
      if (!invite) return;
      typedSession(request).set("inviteToken", request.params.token);
      return redirectToIdp(request, reply, provider);
    });

    /**
     * A refused OIDC login. The browser arrives here by navigation, so it goes
     * back to the app with a code the login screen explains
     * (`?login_error=<code>`); API clients get the JSON error. Codes, not
     * messages: anyone can craft that URL, so it must not carry text.
     */
    const refuseOidc = (request: FastifyRequest, reply: FastifyReply, status: number, code: OidcLoginError, error: string) => {
      audit(request, "oidc.refused", "refused", { detail: code });
      if (request.headers.accept?.includes("text/html")) {
        const url = new URL(postLoginRedirectUrl);
        url.searchParams.set("login_error", code);
        return reply.redirect(url.toString());
      }
      return reply.code(status).send({ error });
    };

    app.get("/oidc/callback", async (request, reply) => {
      if (mode !== "oidc" || oidcConfigs.length === 0) {
        reply.code(404).send({ error: 'auth mode is not "oidc"' });
        return;
      }

      const session = typedSession(request);
      const expectedState = session.get("oidcState");
      const expectedNonce = session.get("oidcNonce");
      const codeVerifier = session.get("oidcCodeVerifier");
      const startedAt = Number(session.get("oidcAt") ?? 0);
      const providerId = session.get("oidcProvider");
      // Consumed on entry, success or failure: a callback URL can't be replayed, and a
      // failed exchange doesn't leave the state reusable. The success path re-stamps
      // oidcProvider for RP logout below.
      unsetSessionKeys(session, ["oidcState", "oidcNonce", "oidcCodeVerifier", "oidcAt"]);

      if (!expectedState || !expectedNonce || !codeVerifier || Date.now() - startedAt > 10 * 60_000) {
        return refuseOidc(request, reply, 400, "failed", "no pending oidc login for this session");
      }

      const provider = providerId !== undefined ? oidcProvider(providerId) : undefined;
      if (!provider) return refuseOidc(request, reply, 400, "failed", "unknown identity provider for this login");
      const oidcClient = await getOidcClient(provider);
      // The registered redirect URL with the query the IdP sent back: behind a proxy that strips a path
      // prefix (Vite's /api), request.url lacks it, and the token exchange's redirect_uri must match exactly.
      const currentUrl = new URL(provider.redirectUrl);
      currentUrl.search = new URL(request.url, currentUrl.origin).search;

      let claims: Awaited<ReturnType<typeof handleOidcCallback>>;
      try {
        claims = await handleOidcCallback(oidcClient, provider, { currentUrl, codeVerifier, expectedState, expectedNonce });
      } catch (error) {
        // A stale or tampered callback, or the IdP refusing the code: the person can simply try again.
        request.log.warn({ err: error }, "oidc callback failed");
        return refuseOidc(request, reply, 400, "failed", "login failed; please try again");
      }

      // Before anything else, on every login: the IdP still lets this person in, and (if required) with a second factor.
      if (!claims.isAuthorized) return refuseOidc(request, reply, 403, "not-authorized", "not authorized");
      if (!oidcMfaOk(claims.raw ?? {}))
        return refuseOidc(request, reply, 403, "mfa-required", "this app needs two-step login - set it up at your identity provider");

      const inviteToken = session.get("inviteToken");
      unsetSessionKeys(session, ["inviteToken"]);
      const invite = inviteToken ? invites.find(inviteToken) : undefined;
      if (inviteToken && !invite)
        return refuseOidc(request, reply, 404, "invite-invalid", "this invite link has expired or was already used - ask for a new one");

      const [existingIdentity] = await db
        .select()
        .from(userIdentity)
        .where(and(eq(userIdentity.provider, "oidc"), eq(userIdentity.issuer, claims.issuer), eq(userIdentity.subject, claims.subject)));

      // user.email is unique, so a match here is unambiguously "the same
      // person" regardless of which provider created that row - switching
      // from a local password to OIDC keeps all data.
      let localUserIdByEmail: number | undefined;
      let emailLinkAllowed = false;
      if (claims.email && !existingIdentity && !invite) {
        const [matchedUser] = await db
          .select()
          .from(user)
          .where(sql`lower(${user.email}) = ${normalizeEmail(claims.email)}`);
        localUserIdByEmail = matchedUser?.id;
        if (localUserIdByEmail !== undefined) {
          // Never onto an account that already has a login at this IdP: that's someone else's.
          const sameIssuer = db
            .select({ id: userIdentity.id })
            .from(userIdentity)
            .where(and(eq(userIdentity.userId, localUserIdByEmail), eq(userIdentity.provider, "oidc"), eq(userIdentity.issuer, claims.issuer)))
            .get();
          // Only onto an account that already proved it owns the address: linking a
          // verified IdP login into a merely-typed (pre-created) account would hand
          // that account to whoever squats the email first (pre-hijacking).
          emailLinkAllowed = !sameIssuer && matchedUser?.emailVerifiedAt != null && (await mayLinkByEmail(localUserIdByEmail));
        }
      }

      const resolution = resolveOidcAccount(claims, {
        identityUserId: existingIdentity?.userId,
        invitedUserId: invite?.userId,
        localUserIdByEmail,
        emailLinkAllowed,
      });

      if (resolution.action === "reject") {
        return refuseOidc(request, reply, 403, resolution.code, resolution.reason);
      }

      let authUserId: number;
      if (resolution.action === "login") {
        authUserId = resolution.userId;
      } else if (resolution.action === "link") {
        // One login per IdP per account: an invited account already tied to another login there can't take a second.
        const taken = db
          .select({ id: userIdentity.id })
          .from(userIdentity)
          .where(and(eq(userIdentity.userId, resolution.userId), eq(userIdentity.provider, "oidc"), eq(userIdentity.issuer, claims.issuer)))
          .get();
        if (taken) return refuseOidc(request, reply, 409, "identity-taken", "this account already has a different login at this identity provider");
        try {
          await db.insert(userIdentity).values({
            userId: resolution.userId,
            provider: "oidc",
            issuer: claims.issuer,
            subject: claims.subject,
          });
        } catch {
          // Lost a race to the unique index: same answer as the pre-check above.
          return refuseOidc(request, reply, 409, "identity-taken", "this account already has a different login at this identity provider");
        }
        authUserId = resolution.userId;
      } else {
        if (!(await signupOpen(claims.email, claims.emailVerified))) {
          return refuseOidc(request, reply, 403, "signup-closed", "signup is closed - ask for an account");
        }
        if (signupCreations.blockedFor(ipBucket(request.ip)) > 0) {
          return refuseOidc(request, reply, 403, "signup-closed", "too many new accounts from this address - try again later");
        }
        signupCreations.fail(ipBucket(request.ip));
        const email = normalizeEmail(claims.email ?? `${claims.subject}@${claims.issuer}`);
        try {
          authUserId = db.transaction((tx) => {
            if (config.signup === "closed") {
              const anyUser = tx.select({ id: user.id }).from(user).limit(1).all().length > 0;
              const bootstrapOk = bootstrapEmail === undefined || (claims.emailVerified && normalizeEmail(claims.email ?? "") === bootstrapEmail);
              if (anyUser || !bootstrapOk) throw new Error("signup race lost");
            }
            const [created] = tx
              .insert(user)
              .values({
                displayName: claimedName(claims.raw) ?? (claims.email ? nameFromEmail(claims.email) : "New user"),
                email,
                createdAt: new Date(),
                ...(claims.emailVerified ? { emailVerifiedAt: new Date() } : {}),
              })
              .returning()
              .all();
            if (!created) throw new Error("user insert returned no row");
            tx.insert(userIdentity).values({ userId: created.id, provider: "oidc", issuer: claims.issuer, subject: claims.subject }).run();
            return created.id;
          });
        } catch {
          return refuseOidc(request, reply, 403, "signup-closed", "signup is closed - ask for an account");
        }
      }

      if (await isDisabled(authUserId)) {
        return refuseOidc(request, reply, 403, "disabled", "account disabled");
      }
      if (invite && invite.userId === authUserId && invites.accept(invite.id)) audit(request, "invite.accept", "ok", { userId: authUserId });
      // Stored issuer-scoped and overwritten unconditionally: a stale sid from an
      // earlier login in this browser must not attach to this one, and two
      // providers' identical sid strings must never collide at back-channel time.
      if (typeof claims.raw?.sid === "string" && claims.raw.sid) session.set("oidcSid", `${claims.issuer}|${claims.raw.sid}`);
      else unsetSessionKeys(session, ["oidcSid"]);
      await completeLogin(request, reply, authUserId, resolution.action === "create", "oidc", claims.raw, "oidc", amrShowsMfa(claims.raw ?? {}));
      session.set("oidcState", "");
      session.set("oidcNonce", "");
      session.set("oidcCodeVerifier", "");
      // Kept (in the encrypted cookie) for RP-initiated logout; the provider names whose end-session URL to build.
      session.set("oidcProvider", oidcProviderId(provider));
      if (claims.idToken) session.set("oidcIdToken", claims.idToken);

      reply.redirect(postLoginRedirectUrl);
    });

    /**
     * Back-channel logout: the IdP POSTs a signed logout token when its session
     * ends; every local login (and token) of that person ends here too, without
     * waiting for the next login's claims check. Invalid tokens get the spec's
     * 400 and end nothing.
     */
    app.post("/oidc/backchannel-logout", async (request, reply) => {
      if (mode !== "oidc" || oidcConfigs.length === 0) return reply.code(404).send({ error: "not_found" });
      const body = (request.body ?? {}) as { logout_token?: unknown };
      const token = typeof body.logout_token === "string" ? body.logout_token : undefined;
      if (!token) return reply.code(400).send({ error: "invalid_logout_token" });
      let claims;
      try {
        claims = await verifyLogoutToken(token, {
          providers: oidcConfigs.map((c) => ({ issuer: c.issuerUrl, clientId: c.clientId })),
          jwksFor,
        });
      } catch (error) {
        audit(request, "oidc.refused", "refused", { detail: "backchannel-logout" });
        request.log.warn({ err: error }, "oidc backchannel logout token refused");
        return reply.code(400).send({ error: "invalid_logout_token" });
      }
      const [identity] = claims.sub
        ? await db
            .select()
            .from(userIdentity)
            .where(and(eq(userIdentity.provider, "oidc"), eq(userIdentity.issuer, claims.iss), eq(userIdentity.subject, claims.sub)))
        : [];
      if (claims.sid) {
        // Sid-scoped (or sid-only) logout: end exactly the logins recorded under it,
        // matched issuer-scoped as stored at login (a bare sid could collide across providers).
        for (const userId of sessions.revokeBySid(`${claims.iss}|${claims.sid}`, identity?.userId)) {
          sessionCache?.dropUser(userId);
          audit(request, "logout", "ok", { userId, detail: "oidc-backchannel-sid" });
        }
      }
      if (identity) {
        db.update(user).set({ sessionsValidAfter: new Date() }).where(eq(user.id, identity.userId)).run();
        sessions.revokeAllForUser(identity.userId);
        apiTokens.revokeAll(identity.userId);
        sessionCache?.dropUser(identity.userId);
        audit(request, "logout", "ok", { userId: identity.userId, detail: "oidc-backchannel" });
      }
      return {};
    });

    // --- api tokens: personal access tokens for this login (service accounts are the app's server-side business) ---

    app.get("/api-tokens", async (request, reply) => {
      const userId = requireLoggedIn(request, reply);
      if (userId === undefined) return;
      return { tokens: apiTokens.list(userId) };
    });

    app.post("/api-tokens", async (request, reply) => {
      const userId = requireLoggedIn(request, reply);
      if (userId === undefined) return;
      if (config.authorize && !(await config.authorize({ userId, sessionId: typedSession(request).get("id") ?? "" }, "auth:createApiToken"))) {
        return reply.code(403).send({ error: "not allowed: auth:createApiToken" });
      }
      const { name, expiresDays, password } = z
        .object({
          name: z.string().trim().min(1).max(80),
          expiresDays: z.number().int().positive().max(3650).optional(),
          // Re-authentication: a bare (possibly stolen) cookie must not mint a lasting credential.
          // Required whenever the account has a login password; OIDC-only accounts have none to give.
          password: z.string().max(1024).optional(),
        })
        .parse(request.body);
      const [identity] = await db
        .select()
        .from(userIdentity)
        .where(and(eq(userIdentity.userId, userId), eq(userIdentity.provider, "local")));
      if (identity?.passwordHash) {
        const wait = reauthFailures.blockedFor(String(userId));
        if (wait > 0) {
          audit(request, "api-token.create", "blocked", { userId });
          return reply.code(429).header("retry-after", wait).send({ error: "too many failed attempts; try again later" });
        }
        reauthFailures.fail(String(userId));
        const provedAt = Date.now();
        if (!password || !(await verifyPasswordHash(identity.passwordHash, password))) {
          audit(request, "api-token.create", "failed", { userId, detail: "wrong password" });
          return reply.code(401).send({ error: "wrong password" });
        }
        if (!passwordStillCurrent(userId, identity.id, identity.passwordHash, provedAt)) {
          audit(request, "api-token.create", "refused", { userId, detail: "changed during reauth" });
          return reply.code(403).send({ error: "session ended - log in again" });
        }
        reauthFailures.clear(String(userId));
      }
      const created = apiTokens.create(userId, { name, expiresDays });
      audit(request, "api-token.create", "ok", { userId, detail: name });
      return { id: created.id, token: created.token, expiresAt: created.expiresAt?.toISOString() ?? null };
    });

    app.delete("/api-tokens/:id", async (request, reply) => {
      const userId = requireLoggedIn(request, reply);
      if (userId === undefined) return;
      const { id } = z.object({ id: z.coerce.number().int() }).parse(request.params);
      if (!apiTokens.revoke(id, userId)) return reply.code(404).send({ error: "not found" });
      audit(request, "api-token.revoke", "ok", { userId });
      return { status: "revoked" };
    });

    // --- sessions: list devices, revoke one, sign out everywhere else -------------------

    app.get("/sessions", async (request, reply) => {
      const userId = requireLoggedIn(request, reply);
      if (userId === undefined) return;
      return { sessions: sessions.listForUser(userId, typedSession(request).get("id")) };
    });

    app.delete("/sessions/:id", async (request, reply) => {
      const userId = requireLoggedIn(request, reply);
      if (userId === undefined) return;
      const { id } = z.object({ id: z.coerce.number().int() }).parse(request.params);
      const row = sessions.findById(id);
      if (!row || row.userId !== userId) return reply.code(404).send({ error: "not found" });
      sessions.revokeById(id);
      sessionCache?.dropSessionByHash(row.sessionIdHash);
      const currentId = typedSession(request).get("id");
      const own = currentId !== undefined && hashSessionId(currentId) === row.sessionIdHash;
      if (own) typedSession(request).delete();
      audit(request, "logout", "ok", { userId, detail: "session revoked" });
      return { status: "revoked", current: own };
    });

    /** "Sign out everywhere else": this login stays, every other one ends (rows and vaults). */
    app.post("/sessions/revoke-others", async (request, reply) => {
      const userId = requireLoggedIn(request, reply);
      if (userId === undefined) return;
      const session = typedSession(request);
      const sessionId = session.get("id") ?? "";
      endOtherSessions(db, session, userId);
      sessionCache?.dropUser(userId, sessionId);
      audit(request, "logout", "ok", { userId, detail: "other sessions revoked" });
      return { status: "revoked_others" };
    });

    // Available in every mode - a no-op convenience in `none` mode (no
    // `authUserId` was ever set there), but also drops the vault's cached
    // DEK session id, so logging out locks the vault too.
    app.post("/logout", async (request) => {
      const session = typedSession(request);
      const sessionId = session.get("id");
      if (sessionId !== undefined) sessionCache?.dropSession(sessionId);
      // Stateless cookies: without this, a copy of this one would still be logged in.
      const loggedOut = session.get("authUserId");
      if (sessionId && loggedOut !== undefined) {
        revokeSession(db, sessionId);
        audit(request, "logout", "ok", { userId: Number(loggedOut) });
      }
      // RP-initiated logout: when the login's provider opted in, hand the browser
      // the IdP's end-session URL (the local session is already gone either way).
      const idToken = session.get("oidcIdToken");
      const provider = oidcProvider(session.get("oidcProvider"));
      session.delete();
      if (provider?.endSession && idToken) {
        try {
          const logoutUrl = buildLogoutUrl(await getOidcClient(provider), { idToken, postLogoutRedirectUrl: postLoginRedirectUrl });
          return { status: "logged_out", logoutUrl };
        } catch (error) {
          request.log.warn({ err: error }, "building the OIDC logout url failed");
        }
      }
      return { status: "logged_out" };
    });
  };
}
