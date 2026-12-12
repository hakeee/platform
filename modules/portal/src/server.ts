import { OperationError, type AnyContract } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, parseRef, resolveOptions, type ModuleOptions, type Ref, type RefAccess } from "@hakeee/module-kit";
import { defineAutomation, say, type Label } from "@hakeee/module-kit/automation";
import type { PortalFileInput, PortalForm, PortalInput, PortalItem, PortalSubmitInput } from "@hakeee/module-kit/portal";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { portalContract, type Access } from "./contract.js";
import * as schema from "./schema.js";

const { portalLink, portalSession } = schema;
const COOKIE = "portal_session";
const L = (en: string, cs: string): Label => ({ en, cs });
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const TOKEN = /^[A-Za-z0-9_-]{40,60}$/;

/** `anna@example.com` → `a***@example.com`: enough for staff to recognise, not to read off a screen. */
export const maskEmail = (email: string) => {
  const at = email.lastIndexOf("@");
  return at <= 0 ? "***" : `${email[0]}***${email.slice(at)}`;
};

/** A kind of record that can have portal access (`client`). */
export interface PortalSubject {
  /** Where links go and whom the portal greets; null when the record has no address (no link can be sent). */
  contact: (ref: Ref, orgId: number) => { email: string; name: string } | null | Promise<{ email: string; name: string } | null>;
  /** Who may send links and see sessions: usually "may this caller see that record", asked of the owning module. */
  access: RefAccess;
}

/** The app's own part of the portal (the client's profile, their bookings). */
export interface PortalSection {
  label: Label;
  /** What the client sees, newest first: computed by the app, which decides what's theirs to see. */
  items: (
    subject: Ref,
    orgId: number,
    language: string,
  ) => readonly Omit<PortalItem, "section" | "sectionLabel" | "file">[] | Promise<readonly Omit<PortalItem, "section" | "sectionLabel" | "file">[]>;
}

export interface PortalMessage {
  to: string;
  name: string;
  /** The link: the portal page with the token after `#`, so it never reaches a server log. Treat it as a secret (messaging's `secret` placeholders). */
  url: string;
  expiresAt: string;
  language: string;
  orgId: number;
  subject: string;
}

export interface PortalOptions extends ModuleOptions {
  /** The kinds of record with portal access, by ref type: `{ client: { contact, access } }`. */
  subjects: Readonly<Record<string, PortalSubject>>;
  /** Modules with a `portal` query (`@hakeee/module-kit/portal`): notes, messaging, files. */
  sources?: readonly AnyContract[];
  /** The app's own sections, shown first. */
  sections?: Readonly<Record<string, PortalSection>>;
  /** The account the portal reads sources as, per org (like rules' automation account). */
  actorOf: (orgId: number) => Caller | null | Promise<Caller | null>;
  /** Sends the link (usually a messaging template with the link as a secret placeholder). Throw when it can't be sent. */
  deliver: (call: Caller, message: PortalMessage) => void | Promise<void>;
  /** The portal's page in the browser, per org (`https://app.example/portal`); links are `<url>#<token>`. */
  url: (orgId: number) => string;
  /** The portal's heading, per org (the business's name). */
  title?: (orgId: number, language: string) => string;
  /** The language links and the portal default to, per org. Default English. */
  language?: (orgId: number) => string;
  /** How long a link works. Default 15 minutes. */
  linkMinutes?: number;
  /** How long a session lasts from opening the link. Default 7 days. */
  sessionDays?: number;
  /** Links per client per hour, so nobody floods an inbox. Default 5. */
  linksPerHour?: number;
  /**
   * Password logins for clients whose accounts live in a *separate* vault-service
   * instance (the client realm: its own db, session secret and MFA key; signup
   * closed, accounts staff-provisioned — see OPERATIONS.md "Client accounts").
   * When set, the portal also accepts that realm's session cookie: the caller is
   * resolved per request, the client picks (or defaults to) one of `subjectsOf`'s
   * refs. Membership in `subjectsOf` *is* the ownership check by default; give
   * `access` to arbitrate further (it sees the client caller,
   * `sessionId: "portal-password:…"`), e.g. "own records only, and writes only
   * to one's own". Derivation must key on the account id (or a mapping made at
   * provisioning), never on the account's current email. Magic links keep
   * working alongside.
   */
  passwordAuth?: {
    caller(request: FastifyRequest): Promise<{ userId: number; sessionId: string } | undefined>;
    subjectsOf(caller: { userId: number; sessionId: string }): Promise<readonly { ref: string; orgId: number }[]>;
    /** Extra ownership arbitration for password callers (default: subjectsOf membership alone). False answers 404. */
    access?: RefAccess;
    /** Where signed-out clients log in (the client realm's login page). */
    loginPath: string;
    /**
     * The client realm's logout endpoint (POST, JSON, credentials sent): the
     * portal's own `/logout` can only end a magic-link session, so the web
     * parts call this too when signed in by password. Same-origin (or CORS-enabled).
     */
    logoutPath?: string;
  };
}

type SourceClient = {
  queries: {
    portal(call: Caller, input: PortalInput): Promise<PortalItem[]>;
    portalFile(call: Caller, input: PortalFileInput): Promise<{ name: string; mimeType: string; base64: string }>;
    portalForms(call: Caller, input: PortalInput): Promise<PortalForm[]>;
  };
  commands: { portalSubmit(call: Caller, input: PortalSubmitInput): Promise<{ ok: true }> };
};
const has = (c: AnyContract, kind: "queries" | "commands", name: string) =>
  name in (((c as unknown as Record<string, object | undefined>)[kind] ?? {}) as object);

export function createPortalServer(options: PortalOptions) {
  const { orgOf, now } = resolveOptions(options);
  const linkMs = (options.linkMinutes ?? 15) * 60_000;
  const sessionMs = (options.sessionDays ?? 7) * 86_400_000;
  const perHour = options.linksPerHour ?? 5;
  const sources = options.sources ?? [];
  for (const c of sources) if (!("portal" in ((c as { queries?: object }).queries ?? {}))) throw new Error(`portal source "${c.id}" has no portal query`);
  const languageOf = (orgId: number) => options.language?.(orgId) ?? "en";
  const subjectTypes = Object.keys(options.subjects);

  return defineServerModule({
    contract: portalContract,
    requires: sources as unknown as readonly [],
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const source = (c: AnyContract) => (ctx.use as unknown as (c: AnyContract) => SourceClient)(c);
      const systemCall = (orgId: number): Caller => ({ userId: 0, sessionId: "portal", orgId });

      /** The subject's type rule, after checking the caller may act on the record. */
      const subjectFor = async (call: Caller, subject: string, mode: "read" | "write") => {
        const ref = parseRef(subject);
        const rule = ref && options.subjects[ref.type];
        if (!ref || !rule) throw new OperationError(400, `no portal for "${ref?.type ?? subject}" records`);
        if (!(await rule.access(call, ref, mode))) throw new OperationError(404, "no such record");
        return { ref, rule };
      };

      async function sendLink(call: Caller, subject: string, language: string | undefined, by: number | null) {
        const { ref, rule } = await subjectFor(call, subject, "write");
        const orgId = orgOf(call);
        const time = now();
        const recent = db
          .select({ id: portalLink.id })
          .from(portalLink)
          .where(and(eq(portalLink.orgId, orgId), eq(portalLink.subject, subject), gt(portalLink.createdAt, time - 3_600_000)))
          .all().length;
        if (recent >= perHour) throw new OperationError(429, "too many links for this client in the last hour");
        const contact = await rule.contact(ref, orgId);
        if (!contact?.email) throw new OperationError(409, "the client has no email address");
        const token = newToken();
        const expiresAt = time + linkMs;
        const sentTo = maskEmail(contact.email);
        const link = db
          .insert(portalLink)
          .values({ orgId, subject, tokenHash: hash(token), sentTo, createdBy: by, createdAt: time, expiresAt })
          .returning()
          .get();
        const lang = language ?? languageOf(orgId);
        try {
          await options.deliver(call, {
            to: contact.email,
            name: contact.name,
            url: `${options.url(orgId)}#${token}`,
            expiresAt: iso(expiresAt),
            language: lang,
            orgId,
            subject,
          });
        } catch (error) {
          db.delete(portalLink).where(eq(portalLink.id, link.id)).run();
          throw error;
        }
        await ctx.emit(call, "invited", { orgId, subject, linkId: link.id, by, at: time });
        await ctx.emit(call, "changed", { subject });
        return { sentTo, expiresAt: iso(expiresAt) };
      }

      // --- the client's side: public routes behind the session cookie ------------------

      const cookieOf = (request: FastifyRequest) => {
        for (const part of (request.headers.cookie ?? "").split(";")) {
          const [k, ...v] = part.trim().split("=");
          if (k === COOKIE) return v.join("=");
        }
        return undefined;
      };
      /** The cookie lives on the portal's routes only (`…/portal`), whatever prefix the app mounts them at. */
      const cookiePath = (request: FastifyRequest) => {
        const path = request.url.split("?")[0]!;
        const i = path.lastIndexOf("/portal/");
        return i >= 0 ? path.slice(0, i + "/portal".length) : "/";
      };
      const setCookie = (request: FastifyRequest, reply: FastifyReply, token: string, maxAge: number) =>
        reply.header(
          "set-cookie",
          `${COOKIE}=${token}; Path=${cookiePath(request)}; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAge / 1000)}${request.protocol === "https" ? "; Secure" : ""}`,
        );
      const sessionOf = (request: FastifyRequest) => {
        const token = cookieOf(request);
        if (!token || !TOKEN.test(token)) return null;
        const time = now();
        const row = db
          .select()
          .from(portalSession)
          .where(eq(portalSession.tokenHash, hash(token)))
          .get();
        if (!row || row.endedAt !== null || row.expiresAt <= time) return null;
        if (time - row.lastSeenAt > 60_000) db.update(portalSession).set({ lastSeenAt: time }).where(eq(portalSession.id, row.id)).run();
        return row;
      };
      /**
       * Who is in the portal and for which subject: a magic-link session (bound to
       * one subject), or a password session from the client realm resolved against
       * the caller's subjects. An explicit subject hint is password-mode intent
       * (the web part sends it only then): it resolves against the password
       * caller first, so a leftover link session for a *different* subject never
       * silently shadows the pick; a hint that matches neither caller is a 404.
       * Without a hint a link session wins, else a single password subject is
       * the default. For `/me` (`forMe`), several password subjects and no hint
       * answer `needsSubject` instead of 404, so the client can pick one.
       */
      type ClientAccess =
        | { subject: string; orgId: number; via: "link" | "password"; subjects?: readonly { ref: string; orgId: number }[] }
        | { needsSubject: true; subjects: readonly { ref: string; orgId: number }[] };
      const passwordClient = async (
        request: FastifyRequest,
        hint: string | undefined,
        mode: "read" | "write",
      ): Promise<ClientAccess | "denied" | undefined> => {
        const pw = options.passwordAuth;
        if (!pw) return undefined;
        const caller = await pw.caller(request);
        if (!caller) return undefined;
        const mine = await pw.subjectsOf(caller);
        const wanted = hint ?? (mine.length === 1 ? mine[0]!.ref : undefined);
        if (wanted === undefined) return "denied";
        const hit = mine.find((m) => m.ref === wanted);
        const ref = hit ? parseRef(hit.ref) : undefined;
        if (!hit || !ref || !options.subjects[ref.type]) return "denied";
        if (pw.access && !(await pw.access({ userId: caller.userId, sessionId: `portal-password:${caller.sessionId}`, orgId: hit.orgId }, ref, mode)))
          return "denied";
        return { subject: hit.ref, orgId: hit.orgId, via: "password", subjects: mine };
      };
      const resolveClient = async (request: FastifyRequest, subjectHint?: string, mode: "read" | "write" = "read", forMe = false): Promise<ClientAccess> => {
        const link = sessionOf(request);
        if (subjectHint !== undefined) {
          const resolved = await passwordClient(request, subjectHint, mode);
          if (resolved && resolved !== "denied") return resolved;
          if (link && link.subject === subjectHint) return { subject: link.subject, orgId: link.orgId, via: "link" };
          // A password caller asking for a subject that isn't theirs (or a link
          // session contradicted by the hint): reveal nothing.
          if (resolved === "denied" || link) throw new OperationError(404, "no such record");
          throw new OperationError(401, "not signed in");
        }
        if (link) return { subject: link.subject, orgId: link.orgId, via: "link" };
        const pw = options.passwordAuth;
        if (pw) {
          const caller = await pw.caller(request);
          if (caller) {
            const mine = await pw.subjectsOf(caller);
            if (forMe && mine.length !== 1) return { needsSubject: true, subjects: mine };
            const hit = mine.length === 1 ? mine[0]! : undefined;
            const ref = hit ? parseRef(hit.ref) : undefined;
            if (!hit || !ref || !options.subjects[ref.type]) throw new OperationError(404, "no such record");
            if (pw.access && !(await pw.access({ userId: caller.userId, sessionId: `portal-password:${caller.sessionId}`, orgId: hit.orgId }, ref, mode)))
              throw new OperationError(404, "no such record");
            return { subject: hit.ref, orgId: hit.orgId, via: "password", subjects: mine };
          }
        }
        throw new OperationError(401, "not signed in");
      };
      /** resolveClient for routes that need a subject, never the picker answer. */
      const resolveSubject = async (request: FastifyRequest, subjectHint?: string, mode: "read" | "write" = "read") => {
        const access = await resolveClient(request, subjectHint, mode);
        if ("needsSubject" in access) throw new OperationError(404, "no such record");
        return access;
      };
      const actor = async (orgId: number) => {
        const a = await options.actorOf(orgId);
        if (!a) throw new OperationError(503, "the portal isn't available right now");
        return { ...a, orgId };
      };
      /** Writes come as JSON only: a form on another site can't send that without asking first. */
      const requireJson = (request: FastifyRequest) => {
        if (!String(request.headers["content-type"] ?? "").startsWith("application/json")) throw new OperationError(415, "send JSON");
      };

      ctx.publicRoutes((app) => {
        app.addHook("onSend", async (_request, reply) => {
          reply.header("cache-control", "no-store");
        });

        app.post<{ Body: { token?: unknown } }>("/redeem", async (request, reply) => {
          requireJson(request);
          const token = typeof request.body?.token === "string" ? request.body.token : "";
          const expired = new OperationError(410, "this link has expired or was already used");
          if (!TOKEN.test(token)) throw expired;
          const time = now();
          const link = db
            .select()
            .from(portalLink)
            .where(eq(portalLink.tokenHash, hash(token)))
            .get();
          if (!link || link.usedAt !== null || link.expiresAt <= time) throw expired;
          // Once: whoever marks it used first gets the session.
          const claimed = db
            .update(portalLink)
            .set({ usedAt: time })
            .where(and(eq(portalLink.id, link.id), isNull(portalLink.usedAt)))
            .run().changes;
          if (claimed !== 1) throw expired;
          const sessionToken = newToken();
          const session = db
            .insert(portalSession)
            .values({
              orgId: link.orgId,
              subject: link.subject,
              tokenHash: hash(sessionToken),
              linkId: link.id,
              createdAt: time,
              lastSeenAt: time,
              expiresAt: time + sessionMs,
            })
            .returning()
            .get();
          setCookie(request, reply, sessionToken, sessionMs);
          const call = systemCall(link.orgId);
          await ctx.emit(call, "entered", { orgId: link.orgId, subject: link.subject, sessionId: session.id, at: time });
          await ctx.emit(call, "changed", { subject: link.subject });
          return { ok: true };
        });

        app.get<{ Querystring: { language?: string; subject?: string } }>("/me", async (request) => {
          const access = await resolveClient(request, request.query.subject, "read", true);
          if ("needsSubject" in access) {
            return {
              needsSubject: true as const,
              passwordLogin: true as const,
              subjects: await Promise.all(
                access.subjects.map(async (m) => {
                  const r = parseRef(m.ref)!;
                  return { ref: m.ref, name: (await options.subjects[r.type]?.contact(r, m.orgId))?.name ?? "" };
                }),
              ),
            };
          }
          const ref = parseRef(access.subject)!;
          const language = /^[a-z]{2,3}$/.test(request.query.language ?? "") ? request.query.language! : languageOf(access.orgId);
          const contact = await options.subjects[ref.type]?.contact(ref, access.orgId);
          const linkSession = access.via === "link" ? sessionOf(request) : null;
          return {
            name: contact?.name ?? "",
            title: options.title?.(access.orgId, language) ?? "",
            language: languageOf(access.orgId),
            expiresAt: linkSession ? iso(linkSession.expiresAt) : null,
            ...(access.via === "password"
              ? {
                  passwordLogin: true as const,
                  ...(options.passwordAuth?.logoutPath ? { logoutPath: options.passwordAuth.logoutPath } : {}),
                  subject: access.subject,
                  subjects: await Promise.all(
                    (access.subjects ?? []).map(async (m) => {
                      const r = parseRef(m.ref)!;
                      return { ref: m.ref, name: (await options.subjects[r.type]?.contact(r, m.orgId))?.name ?? "" };
                    }),
                  ),
                }
              : {}),
          };
        });

        /** What sign-in the signed-out page can offer (checked before /me answers 401). */
        app.get("/auth-mode", async () => ({
          passwordLogin: options.passwordAuth !== undefined,
          ...(options.passwordAuth
            ? { loginPath: options.passwordAuth.loginPath, ...(options.passwordAuth.logoutPath ? { logoutPath: options.passwordAuth.logoutPath } : {}) }
            : {}),
        }));

        app.get<{ Querystring: { language?: string; subject?: string } }>("/items", async (request) => {
          const access = await resolveSubject(request, request.query.subject);
          const ref = parseRef(access.subject)!;
          const language = /^[a-z]{2,3}$/.test(request.query.language ?? "") ? request.query.language! : languageOf(access.orgId);
          const call = await actor(access.orgId);
          const email = (await options.subjects[ref.type]?.contact(ref, access.orgId))?.email;
          const sections: { key: string; label: string; items: (PortalItem & { source: string })[] }[] = [];
          for (const [key, section] of Object.entries(options.sections ?? {})) {
            const items = await Promise.resolve(section.items(ref, access.orgId, language)).catch(() => []);
            const label = say(section.label, language);
            if (items.length) sections.push({ key, label, items: items.map((i) => ({ ...i, section: key, sectionLabel: label, source: "app" })) });
          }
          // A source that fails is left out: the portal shows the rest.
          const lists = await Promise.all(
            sources.map((c) =>
              source(c)
                .queries.portal(call, { subject: access.subject, language, ...(email ? { email } : {}) })
                .then(
                  (items) => items.map((i) => ({ ...i, source: c.id })),
                  () => [],
                ),
            ),
          );
          for (const item of lists.flat()) {
            const key = `${item.source}.${item.section}`;
            let section = sections.find((x) => x.key === key);
            if (!section) sections.push((section = { key, label: item.sectionLabel, items: [] }));
            section.items.push(item);
          }
          for (const section of sections) section.items.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
          return { sections };
        });

        app.get<{ Querystring: { source?: string; id?: string; subject?: string } }>("/file", async (request, reply) => {
          const access = await resolveSubject(request, request.query.subject);
          const c = sources.find((x) => x.id === request.query.source);
          if (!c || !("portalFile" in ((c as { queries?: object }).queries ?? {})) || !request.query.id) throw new OperationError(404, "no such file");
          const file = await source(c).queries.portalFile(await actor(access.orgId), { subject: access.subject, id: request.query.id });
          // Always a download, never rendered in the portal's origin.
          return reply
            .header("content-type", file.mimeType || "application/octet-stream")
            .header("x-content-type-options", "nosniff")
            .header("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`)
            .send(Buffer.from(file.base64, "base64"));
        });

        // Forms the client was asked to fill in, from the sources that have them.
        app.get<{ Querystring: { language?: string; subject?: string } }>("/forms", async (request) => {
          const access = await resolveSubject(request, request.query.subject);
          const ref = parseRef(access.subject)!;
          const language = /^[a-z]{2,3}$/.test(request.query.language ?? "") ? request.query.language! : languageOf(access.orgId);
          const call = await actor(access.orgId);
          const email = (await options.subjects[ref.type]?.contact(ref, access.orgId))?.email;
          const lists = await Promise.all(
            sources
              .filter((c) => has(c, "queries", "portalForms") && has(c, "commands", "portalSubmit"))
              .map((c) =>
                source(c)
                  .queries.portalForms(call, { subject: access.subject, language, ...(email ? { email } : {}) })
                  .then(
                    (forms) => forms.map((f) => ({ ...f, source: c.id })),
                    () => [],
                  ),
              ),
          );
          return { forms: lists.flat() };
        });

        app.post<{ Body: { source?: unknown; id?: unknown; answers?: unknown; language?: unknown; subject?: unknown } }>("/forms/submit", async (request) => {
          requireJson(request);
          // A submit is a write: password access rules see mode "write" here.
          const access = await resolveSubject(request, typeof request.body?.subject === "string" ? request.body.subject : undefined, "write");
          const c = sources.find((x) => x.id === request.body?.source && has(x, "commands", "portalSubmit"));
          const id = request.body?.id;
          const answers = request.body?.answers;
          if (!c || typeof id !== "string" || !answers || typeof answers !== "object" || Array.isArray(answers)) throw new OperationError(404, "no such form");
          const language =
            typeof request.body?.language === "string" && /^[a-z]{2,3}$/.test(request.body.language) ? request.body.language : languageOf(access.orgId);
          await source(c).commands.portalSubmit(await actor(access.orgId), {
            subject: access.subject,
            id,
            answers: answers as PortalSubmitInput["answers"],
            language,
          });
          return { ok: true };
        });

        app.post("/logout", async (request, reply) => {
          requireJson(request);
          const s = sessionOf(request);
          if (s) {
            db.update(portalSession).set({ endedAt: now() }).where(eq(portalSession.id, s.id)).run();
            await ctx.emit(systemCall(s.orgId), "changed", { subject: s.subject });
          }
          setCookie(request, reply, "", 0);
          return { ok: true };
        });
      });

      // --- privacy ----------------------------------------------------------------------

      for (const type of subjectTypes)
        ctx.privacy.handle(type, {
          export: (_call, id) => {
            const subject = `${type}:${id}`;
            const links = db.select().from(portalLink).where(eq(portalLink.subject, subject)).all();
            const sessions = db.select().from(portalSession).where(eq(portalSession.subject, subject)).all();
            return links.length || sessions.length
              ? {
                  portalLinks: links.map((l) => ({ sentTo: l.sentTo, createdAt: iso(l.createdAt), usedAt: isoOrNull(l.usedAt) })),
                  portalSessions: sessions.map((x) => ({ createdAt: iso(x.createdAt), lastSeenAt: iso(x.lastSeenAt) })),
                }
              : undefined;
          },
          erase: (_call, id) => {
            const subject = `${type}:${id}`;
            const links = db.delete(portalLink).where(eq(portalLink.subject, subject)).run().changes;
            return { removed: links + db.delete(portalSession).where(eq(portalSession.subject, subject)).run().changes };
          },
        });
      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select({ id: portalLink.id }).from(portalLink).where(eq(portalLink.createdBy, userId)).all().length;
          return n ? { portalLinksSent: n } : undefined;
        },
        erase: (_call, userId) => ({ anonymized: db.update(portalLink).set({ createdBy: null }).where(eq(portalLink.createdBy, userId)).run().changes }),
      });

      // --- rules ------------------------------------------------------------------------

      const automation = defineAutomation<Caller>({
        contract: portalContract,
        triggers: {
          entered: {
            label: L("A client opens the portal", "Klient otevře portál"),
            fields: [{ path: "subject", label: L("The client", "Klient"), kind: "ref", ...(subjectTypes.length === 1 ? { ref: subjectTypes[0]! } : {}) }],
            idFrom: ["sessionId"],
          },
        },
        actions: {
          invite: {
            label: L("Email a client a portal link", "Poslat klientovi odkaz do portálu"),
            params: [
              {
                key: "subject",
                label: L("The client", "Klient"),
                kind: "ref",
                required: true,
                ...(subjectTypes.length === 1 ? { ref: subjectTypes[0]! } : {}),
                help: L("Usually {ref} or {about}: the client of the event.", "Obvykle {ref} nebo {about}: klient z události."),
              },
            ],
            returns: [{ path: "sentTo", label: L("Sent to (masked)", "Posláno na (skryté)") }],
            run: async (call, p, { language }) => sendLink(call, String(p.subject), language, call.userId || null),
          },
        },
      });

      return {
        queries: {
          access: async (call, { subject }): Promise<Access> => {
            await subjectFor(call, subject, "read");
            const orgId = orgOf(call);
            const time = now();
            return {
              links: db
                .select()
                .from(portalLink)
                .where(and(eq(portalLink.orgId, orgId), eq(portalLink.subject, subject)))
                .orderBy(desc(portalLink.id))
                .limit(20)
                .all()
                .map((l) => ({
                  id: l.id,
                  sentTo: l.sentTo,
                  createdBy: l.createdBy,
                  createdAt: iso(l.createdAt),
                  expiresAt: iso(l.expiresAt),
                  usedAt: isoOrNull(l.usedAt),
                })),
              sessions: db
                .select()
                .from(portalSession)
                .where(
                  and(eq(portalSession.orgId, orgId), eq(portalSession.subject, subject), isNull(portalSession.endedAt), gt(portalSession.expiresAt, time)),
                )
                .orderBy(desc(portalSession.id))
                .all()
                .map((x) => ({ id: x.id, createdAt: iso(x.createdAt), lastSeenAt: iso(x.lastSeenAt), expiresAt: iso(x.expiresAt) })),
            };
          },
          automation: automation.catalog,
        },
        commands: {
          invite: (call, { subject, language }) => sendLink(call, subject, language, call.userId),
          revoke: async (call, { subject }) => {
            await subjectFor(call, subject, "write");
            const orgId = orgOf(call);
            const time = now();
            const sessions = db
              .update(portalSession)
              .set({ endedAt: time })
              .where(and(eq(portalSession.orgId, orgId), eq(portalSession.subject, subject), isNull(portalSession.endedAt)))
              .run().changes;
            const links = db
              .update(portalLink)
              .set({ expiresAt: time })
              .where(and(eq(portalLink.orgId, orgId), eq(portalLink.subject, subject), isNull(portalLink.usedAt), gt(portalLink.expiresAt, time)))
              .run().changes;
            await ctx.emit(call, "changed", { subject });
            return { sessions, links };
          },
          automate: automation.automate,
        },
      };
    },
  });
}
