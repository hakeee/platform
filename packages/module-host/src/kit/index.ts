/**
 * The server kit: what every app's API needs to be safe on the internet, so a
 * new app starts hardened instead of copying it. Plain functions over Fastify
 * and the environment (passed in, so they can be tested). The environment
 * names are the platform's: `WEB_ORIGIN`, `COOKIE_SECURE`, `TRUST_PROXY`,
 * `HOST`, `NODE_ENV`, `SESSION_SECRET`, vault-service's `AUTH_MODE`, `MFA_*`,
 * `OIDC_*`, and IAM's `IAM_ROOT_EMAIL` / `IAM_OIDC_ROLE_MAP`.
 */
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest, FastifyServerOptions } from "fastify";

/** The key for an app's own per-address limits: an IPv6 network counts as one address (`ipBucket(request.ip)`). */
export { ipBucket } from "../server/ipBucket.js";

type Env = Readonly<Record<string, string | undefined>>;

const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** The web app's origins (`WEB_ORIGIN`, comma-separated; the first is the one links point at). */
export function webOrigins(env: Env, fallback: readonly string[] = []): string[] {
  const origins = list(env.WEB_ORIGIN);
  return origins.length ? origins : [...fallback];
}

/** Cookies only over HTTPS: on when the first web origin is https, or forced with `COOKIE_SECURE`. */
export function cookieSecure(env: Env, origins = webOrigins(env)): boolean {
  if (env.COOKIE_SECURE) return env.COOKIE_SECURE === "true";
  return origins[0]?.startsWith("https://") ?? false;
}

/**
 * Fastify's `trustProxy` from `TRUST_PROXY`: behind a reverse proxy, so per-IP limits see the client's
 * address instead of the proxy's. "true", a hop count, or addresses/CIDRs; unset = no proxy.
 */
export function trustProxy(env: Env): boolean | string[] | ((address: string, hop: number) => boolean) {
  const value = env.TRUST_PROXY?.trim();
  if (!value || value === "false") return false;
  if (value === "true") return true;
  if (/^\d+$/.test(value)) return (_address, hop) => hop < Number(value);
  return list(value);
}

export const isProduction = (env: Env) => env.NODE_ENV === "production";

/** Where to listen. Production: loopback unless `HOST` says otherwise, so only the proxy in front reaches it. */
export const listenHost = (env: Env) => env.HOST?.trim() || (isProduction(env) ? "127.0.0.1" : "0.0.0.0");

/** Long random path segments (feed links, status tokens) masked, for request logs. */
export const redactUrl = (url: string) => url.replace(/[A-Za-z0-9_-]{20,}/g, "[token]");

/** Fastify's `logger` option: request lines without secret links. */
export function requestLogger(): Exclude<FastifyServerOptions["logger"], FastifyBaseLogger | undefined> {
  return {
    serializers: {
      req: (req: { method: string; url: string; hostname?: string; ip?: string }) => ({
        method: req.method,
        url: redactUrl(req.url),
        host: req.hostname,
        remoteAddress: req.ip,
      }),
    },
  };
}

/**
 * The session cookie for `@fastify/secure-session`. Lax, not Strict: an OIDC
 * login comes back from the identity provider as a cross-site redirect. On
 * https it's `__Host-session`, which browsers refuse unless this host set it
 * with Secure and path=/ (a sibling subdomain can't plant one); plain http
 * (local dev) can't use the prefix.
 */
export function sessionCookie(secure: boolean) {
  return {
    cookieName: secure ? "__Host-session" : "session",
    cookie: { path: "/", sameSite: "lax" as const, secure, httpOnly: true },
  };
}

export interface HardenOptions {
  /** The web app's origins: state-changing requests from anywhere else are refused. */
  origins: readonly string[];
  /** HTTPS: adds HSTS. */
  secure: boolean;
  /** Paths open to other sites on purpose because they use no cookie (default `/p/`, module-host's public routes). */
  openPrefixes?: readonly string[];
}

/**
 * Cross-site request forgery and response headers. A page elsewhere can make
 * the browser send our cookie, but browsers always say where such a request
 * comes from, so anything but GET/HEAD/OPTIONS from a foreign `Origin` (or
 * `Origin: null`) gets a 403. Every response says: don't sniff, don't frame,
 * no referrer (URLs may hold tokens), nothing may load (an API serves no
 * pages), and HSTS on https.
 */
export function hardenApp(app: FastifyInstance, options: HardenOptions): void {
  const origins = new Set(options.origins);
  const open = options.openPrefixes ?? ["/p/"];
  app.addHook("onRequest", async (request, reply) => {
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;
    if (open.some((prefix) => request.url.startsWith(prefix))) return;
    const origin = request.headers.origin;
    if (origin !== undefined && !origins.has(origin)) return reply.code(403).send({ error: "cross-site request refused" });
  });
  // Not async: Fastify takes a reply as sent only once it's written, and every async onSend hook (with @fastify/otel, two
  // ticks each) puts that off. Meanwhile a handler that answered without `return reply` is answered again, and a hook's
  // refusal goes on to the route. The app's own onSend hooks have to be the same (`done(null, payload)`).
  app.addHook("onSend", (_request, reply, payload, done) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-frame-options", "DENY");
    reply.header("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    if (options.secure) reply.header("strict-transport-security", "max-age=15552000");
    done(null, payload);
  });
}

/** Every log line of a logged-in request carries the account id ("request completed" included). */
export function logUserIds(app: FastifyInstance, userIdOf: (request: FastifyRequest) => number | undefined): void {
  app.addHook("preHandler", async (request, reply) => {
    const userId = userIdOf(request);
    if (userId === undefined) return;
    request.log = request.log.child({ userId });
    reply.log = request.log;
  });
}

/**
 * Closes the app on SIGTERM / SIGINT, then exits (forced after `timeoutMs`).
 * In a container the API is PID 1, which ignores SIGTERM unless it handles
 * it: without this every stop waits out the timeout and ends in SIGKILL,
 * mid-request.
 */
export function closeOnSignals(app: FastifyInstance, options: { timeoutMs?: number } = {}): void {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      app.log.info(`${signal}: closing`);
      setTimeout(() => process.exit(1), options.timeoutMs ?? 8000).unref();
      app.close().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
  }
}

export interface ProductionOptions {
  /** How root is created, appended to the IAM_ROOT_EMAIL problem (e.g. "create it with npm run create-root"). */
  rootHint?: string;
  /** The app's own checks, added to the list. */
  extra?: (env: Env) => readonly string[];
  /**
   * The app leaves two-step login to each person (single mode): `MFA_REQUIRED=off` is then a setting, not a problem. Those who set
   * a second step up are still asked for it; the others log in with their password alone. Without it, production requires `all`.
   */
  mfaOptional?: boolean;
}

/**
 * What stops a production start (`NODE_ENV=production`): settings that are
 * fine on a laptop but a hole on the internet. An empty list means go.
 * This only *lists* problems (from env names — it cannot see constructed
 * config); call `mustPassProductionProblems` at boot to enforce it.
 */
export function productionProblems(env: Env, options: ProductionOptions = {}): string[] {
  const problems: string[] = [];
  const set = (name: string) => Boolean(env[name]?.trim());
  const hexSecret = (name: string): string | undefined => {
    const value = env[name]?.trim() ?? "";
    if (!/^[0-9a-f]{64}$/i.test(value)) {
      problems.push(`${name} must be 32 bytes as hex (openssl rand -hex 32)`);
      return undefined;
    }
    // One byte repeated 32 times ("abab…", "0000…") is hex-shaped but has no entropy.
    if (/^([0-9a-f]{2})\1+$/i.test(value)) problems.push(`${name} looks like a repeated byte, not a generated secret`);
    return value.toLowerCase();
  };
  const sessionSecret = hexSecret("SESSION_SECRET");
  if (!set("IAM_ROOT_EMAIL")) problems.push(`IAM_ROOT_EMAIL must be set: the root account's email${options.rootHint ? ` (${options.rootHint})` : ""}`);

  const mode = env.AUTH_MODE ?? "single";
  if (mode === "single") {
    const mfaKey = hexSecret("MFA_KEY");
    if (mfaKey && sessionSecret && mfaKey === sessionSecret)
      problems.push("SESSION_SECRET and MFA_KEY must be different secrets: one leak must not unwrap both");
    const mfaRequired = env.MFA_REQUIRED?.trim() || "all";
    if (options.mfaOptional) {
      if (mfaRequired !== "all" && mfaRequired !== "off") problems.push(`MFA_REQUIRED must be all or off, not ${mfaRequired}`);
    } else if (mfaRequired !== "all") problems.push("MFA_REQUIRED must be all: two-step login is required for everyone");
  } else if (mode === "oidc") {
    for (const name of ["OIDC_ISSUER_URL", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_REDIRECT_URL"])
      if (!set(name)) problems.push(`${name} must be set for AUTH_MODE=oidc`);
    if (set("OIDC_ISSUER_URL") && !env.OIDC_ISSUER_URL!.trim().startsWith("https://"))
      problems.push("OIDC_ISSUER_URL must be https: discovery/JWKS over plaintext lets a MITM mint tokens");
    if (set("OIDC_REDIRECT_URL") && !env.OIDC_REDIRECT_URL!.trim().startsWith("https://")) problems.push("OIDC_REDIRECT_URL must be https");
    if (!set("OIDC_ROLES_CLAIM")) problems.push("OIDC_ROLES_CLAIM must be set: without it anyone the IdP accepts may log in");
    if (!set("IAM_OIDC_ROLE_MAP")) problems.push("IAM_OIDC_ROLE_MAP must be set: OIDC accounts get their roles only from it");
    if (env.OIDC_REQUIRE_MFA !== "true") problems.push("OIDC_REQUIRE_MFA must be true: two-step login is required for everyone");
    if (env.OIDC_LINK_BY_EMAIL === "true") problems.push("OIDC_LINK_BY_EMAIL must be off: people join by invite");
  } else {
    problems.push(`AUTH_MODE must be single or oidc, not ${mode}`);
  }

  const origins = list(env.WEB_ORIGIN);
  if (!origins.length) problems.push("WEB_ORIGIN must be set: the https address people open");
  for (const origin of origins) if (!origin.startsWith("https://")) problems.push(`WEB_ORIGIN must be https only, not ${origin}`);
  // Any set-but-not-"true" value ("false", "0", "FALSE", "no") reads as insecure by the cookie helper.
  if (set("COOKIE_SECURE") && env.COOKIE_SECURE!.trim() !== "true") problems.push("COOKIE_SECURE must be true: the session cookie goes over https only");

  const proxy = env.TRUST_PROXY?.trim();
  if (!proxy || proxy === "false")
    problems.push("TRUST_PROXY must be set (a hop count like 1, or the proxy's address): otherwise every client shares the proxy's rate limits");
  else if (proxy === "true")
    problems.push("TRUST_PROXY must be a hop count or the proxy's address, not true: true lets clients fake their address in X-Forwarded-For");
  else if (proxy === "*" || /(^|,)\s*(0\.0\.0\.0\/0|::\/0)\s*(,|$)/.test(proxy))
    problems.push("TRUST_PROXY must not trust every address (*, 0.0.0.0/0): clients could fake X-Forwarded-For and defeat per-address rate limits");
  else if (/^\d+$/.test(proxy) && Number(proxy) > 10) problems.push("TRUST_PROXY hop count is implausibly large: name the proxy address instead");
  return [...problems, ...(options.extra?.(env) ?? [])];
}

/**
 * The boot gate: throws with every production problem listed, so a misconfigured
 * deploy fails at startup instead of serving insecurely. Call it before listen:
 *
 * ```ts
 * mustPassProductionProblems(process.env);
 * ```
 */
/** The constructed config an app actually wired — what `productionProblems` (env names) cannot see. */
export interface ProductionConfigActual {
  authMode: string;
  signup?: string;
  allowOpenSignup?: boolean;
  /** Single mode: an `mfa` config was passed to createAuthRoutes. */
  mfaConfigured?: boolean;
  oidcRequireMfa?: boolean;
  /** As passed to createAuthRoutes: `false`, a predicate, or undefined (the linking default). */
  linkByEmail?: unknown;
  authorizePresent: boolean;
  allowMissingAuthorize?: boolean;
  webOrigins?: readonly string[];
  /** `false` when live sockets are disabled; otherwise the origins passed to the host. */
  liveOrigins?: readonly string[] | false;
  sessionCookieSecure?: boolean;
}

/**
 * Cross-checks the *constructed* production config (the factories' own throws in
 * vault-service/module-host cover mode/signup/authorize/live; this adds the
 * cross-factory pieces no single factory can see). Returns the problem list.
 */
export function productionConfigProblems(actual: ProductionConfigActual): string[] {
  const problems: string[] = [];
  if (actual.authMode === "none") problems.push("auth mode 'none' has no login at all");
  if (actual.signup !== "closed" && actual.allowOpenSignup !== true) problems.push("signup must be 'closed' (or allowOpenSignup acknowledged)");
  if (actual.authMode === "single" && !actual.mfaConfigured) problems.push("single mode without an mfa config: password-only login");
  if (actual.authMode === "oidc" && !actual.oidcRequireMfa) problems.push("oidcRequireMfa must be truthy");
  if (actual.authMode === "oidc" && actual.linkByEmail === undefined)
    problems.push("linkByEmail is unset (defaults to linking by verified email) - set it explicitly");
  if (!actual.authorizePresent && actual.allowMissingAuthorize !== true) problems.push("no authorize wired: every operation allowed for any logged-in caller");
  if (actual.authMode !== "none" && (!actual.webOrigins || actual.webOrigins.length === 0))
    problems.push("webOrigins must be set on the auth/vault routes (CSRF guard)");
  for (const origin of actual.webOrigins ?? []) if (!origin.startsWith("https://")) problems.push(`web origin must be https: ${origin}`);
  if (actual.liveOrigins !== false && !(actual.liveOrigins && actual.liveOrigins.length > 0)) problems.push("live sockets need origins (or live: false)");
  if (actual.sessionCookieSecure === false) problems.push("session cookie must be Secure in production");
  return problems;
}

/** Throws with every constructed-config problem listed. Call at boot with what you actually wired. */
export function assertProductionConfig(actual: ProductionConfigActual): void {
  const problems = productionConfigProblems(actual);
  if (problems.length > 0) throw new Error(`refusing to start in production:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
}

export function mustPassProductionProblems(env: Env, options: ProductionOptions = {}): void {
  const problems = productionProblems(env, options);
  if (problems.length > 0) throw new Error(`refusing to start in production:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
}
