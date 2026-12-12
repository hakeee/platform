import type { FastifyReply, FastifyRequest } from "fastify";
import { isAuthorized, type AuthMode } from "./auth/mode.js";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { passwordChangeRequired, sessionStatus } from "./accountStatus.js";
import { typedSession } from "./session.js";

/**
 * One hook, behavior branches on `mode` - everything downstream is
 * identical regardless of mode. Auth and vault unlock are separate
 * concerns: this only decides who can call the API at all, not whether
 * their vault happens to be unlocked. Use the same `requireAuth` for
 * every other protected route group in your app, not just this
 * package's own routes, so the gate is consistent app-wide.
 */
/**
 * Cross-site guard for cookie-authenticated routes: anything but
 * GET/HEAD/OPTIONS whose `Origin` is present and not one of the web app's
 * origins is refused (403). Browsers always send `Origin` on such requests;
 * non-browser clients don't, and pass. This is the CSRF defence that lets the
 * session cookie be `SameSite=Lax` (which the OIDC return needs) — mount it on
 * the auth/vault routes (their `webOrigins` option does) or app-wide
 * (module-host's kit `hardenApp` does the same check among its headers).
 */
export function crossSiteGuard(origins: readonly string[]) {
  const allowed = new Set(origins);
  return async function guard(request: FastifyRequest, reply: FastifyReply) {
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;
    const origin = request.headers.origin;
    if (origin !== undefined && !allowed.has(origin)) {
      reply.code(403).send({ error: "cross-site request refused" });
    }
  };
}

export function createRequireAuth(mode: AuthMode, options: { db?: BetterSQLite3Database<any>; origins?: readonly string[] } = {}) {
  const guard = options.origins ? crossSiteGuard(options.origins) : undefined;
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
    if (guard) {
      await guard(request, reply);
      if (reply.sent) return;
    }
    const session = typedSession(request);
    const authUserId = session.get("authUserId");

    if (!isAuthorized(mode, authUserId)) {
      reply.code(401).send({ error: "login required" });
      return;
    }
    // A login on an admin-set temporary password must change it before anything
    // else: only the change itself, logout and status pass. (The auth routes
    // stamp `mustChangePassword` on the session at login; /auth/status surfaces
    // it so the UI can force the change screen.)
    if (passwordChangeRequired(session)) {
      const path = new URL(request.url, "http://localhost").pathname;
      const allowed = path.endsWith("/auth/password") || path.endsWith("/auth/logout") || path.endsWith("/auth/status");
      if (!allowed) {
        reply.code(403).send({ error: "password change required", code: "password_change_required" });
        return;
      }
    }
    // With the db, disabled accounts and sessions from before "log out
    // everywhere" end here, even though their cookie is still valid.
    if (options.db && mode !== "none" && sessionStatus(options.db, session) === "ended") {
      session.delete();
      reply.code(401).send({ error: "session ended" });
    }
  };
}
