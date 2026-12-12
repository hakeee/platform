import { defineContract, OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller, type ServerContext } from "@hakeee/module-host/server";
import { portalFileQuery, portalFormsQuery, portalQuery, portalSubmitCommand } from "@hakeee/module-kit/portal";
import { createTestHost } from "@hakeee/testing";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { portalContract } from "./contract.js";
import { createPortalServer, maskEmail, type PortalMessage, type PortalOptions } from "./server.js";

// A portal source standing in for notes or files: one note for client 4, one shared file, and who asked.
const docsContract = defineContract({ id: "docs", version: 1, queries: { portal: portalQuery, portalFile: portalFileQuery } });
let askedAs: Caller[] = [];
const docs = defineServerModule({
  contract: docsContract,
  implement: () => ({
    queries: {
      portal: (call, { subject, language }) => {
        askedAs.push(call);
        return subject === "client:4"
          ? [
              {
                id: "n1",
                section: "notes",
                sectionLabel: language === "cs" ? "Poznámky" : "Notes",
                title: "After the lesson",
                body: "Rex did well.",
                date: "2026-12-01T10:00:00.000Z",
              },
              {
                id: "7",
                section: "files",
                sectionLabel: "Files",
                title: "plan.pdf",
                date: "2026-12-02T10:00:00.000Z",
                file: { name: "plan.pdf", mimeType: "application/pdf", size: 4 },
              },
            ]
          : [];
      },
      portalFile: (_call, { subject, id }) => {
        if (subject !== "client:4" || id !== "7") throw new OperationError(404, "no such file");
        return { name: "plan.pdf", mimeType: "application/pdf", base64: Buffer.from("%PDF").toString("base64") };
      },
    },
  }),
});

// A source with a form for client 4 to fill in, like the forms module.
const intakeContract = defineContract({
  id: "intake",
  version: 1,
  queries: { portal: portalQuery, portalForms: portalFormsQuery },
  commands: { portalSubmit: portalSubmitCommand },
});
const received: { subject: string; id: string; answers: unknown; as: Caller }[] = [];
const intake = defineServerModule({
  contract: intakeContract,
  implement: () => ({
    queries: {
      portal: () => [],
      portalForms: (_call, { subject }) =>
        subject === "client:4" && !received.length
          ? [{ id: "r1", title: "Intake", fields: [{ key: "dog", label: "Dog", kind: "text" as const, required: true }], due: "2026-12-10" }]
          : [],
    },
    commands: {
      portalSubmit: (call, { subject, id, answers }) => {
        if (subject !== "client:4" || id !== "r1") throw new OperationError(404, "no such form");
        if (!answers.dog) throw new OperationError(400, "answers don't pass: dog required");
        received.push({ subject, id, answers, as: call });
        return { ok: true as const };
      },
    },
  }),
});

// Runs privacy hooks, like the app's coordinator.
let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

const CLIENTS: Record<string, { email: string; name: string } | null> = { "4": { email: "anna@example.com", name: "Anna" }, "5": null };

async function setup(extra: { linksPerHour?: number; passwordAuth?: PortalOptions["passwordAuth"] } = {}) {
  let clock = Date.parse("2026-12-08T10:00:00Z");
  const sent: PortalMessage[] = [];
  received.length = 0;
  const t = createTestHost([
    docs,
    intake,
    coordinator,
    createPortalServer({
      subjects: {
        client: {
          contact: (ref) => CLIENTS[ref.id] ?? null,
          // Users 1 and 2 work with clients; user 3 doesn't.
          access: (call) => call.userId !== 3,
        },
      },
      sources: [docsContract, intakeContract],
      sections: {
        profile: { label: { en: "Your dog", cs: "Váš pes" }, items: (ref) => (ref.id === "4" ? [{ id: "dog", title: "Rex", body: "Border collie" }] : []) },
      },
      actorOf: (orgId) => ({ userId: 9, sessionId: "automation", orgId }),
      deliver: (_call, message) => void sent.push(message),
      url: () => "https://app.example/portal",
      title: () => "Studio Praha",
      now: () => clock,
      ...extra,
    }),
  ]);
  const portal = t.host.client(portalContract);
  const app = Fastify();
  await app.register(t.host.publicRoutes, { prefix: "/p" });
  const tokenOf = (m: PortalMessage) => m.url.slice(m.url.indexOf("#") + 1);
  const redeem = (token: string) => app.inject({ method: "POST", url: "/p/portal/redeem", payload: { token } });
  const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers["set-cookie"]).split(";")[0]!;
  const get = (url: string, cookie?: string) => app.inject({ url: `/p/portal${url}`, headers: cookie ? { cookie } : {} });
  return { ...t, portal, app, sent, tokenOf, redeem, cookieOf, get, tick: (ms: number) => (clock += ms) };
}

describe("portal links", () => {
  it("emails a link to the client's address, once per click, and shows staff when", async () => {
    const { portal, as, sent, redeem, tokenOf, cookieOf } = await setup();
    expect(await portal.commands.invite(as(2, 1), { subject: "client:4" })).toEqual({ sentTo: "a***@example.com", expiresAt: "2026-12-08T10:15:00.000Z" });
    expect(sent).toEqual([
      expect.objectContaining({ to: "anna@example.com", name: "Anna", language: "en", orgId: 1, subject: "client:4", expiresAt: "2026-12-08T10:15:00.000Z" }),
    ]);
    expect(sent[0]!.url).toMatch(/^https:\/\/app\.example\/portal#[A-Za-z0-9_-]{43}$/);

    const first = await redeem(tokenOf(sent[0]!));
    expect(first.statusCode).toBe(200);
    expect(String(first.headers["set-cookie"])).toMatch(/^portal_session=[A-Za-z0-9_-]{43}; Path=\/p\/portal; HttpOnly; SameSite=Strict; Max-Age=604800$/);
    expect(cookieOf(first)).not.toContain(tokenOf(sent[0]!));
    // Used: a second click (or a forwarded email) gets nothing.
    expect((await redeem(tokenOf(sent[0]!))).statusCode).toBe(410);

    const access = await portal.queries.access(as(1, 1), { subject: "client:4" });
    expect(access.links).toEqual([expect.objectContaining({ sentTo: "a***@example.com", createdBy: 2, usedAt: "2026-12-08T10:00:00.000Z" })]);
    expect(access.sessions).toHaveLength(1);
    expect(JSON.stringify(access)).not.toContain("anna@example.com");
  });

  it("refuses expired and made-up links, other people's clients, clients without an address and floods", async () => {
    const { portal, as, sent, redeem, tokenOf, tick, app } = await setup({ linksPerHour: 2 });
    await portal.commands.invite(as(2, 1), { subject: "client:4" });
    tick(16 * 60_000);
    expect((await redeem(tokenOf(sent[0]!))).statusCode).toBe(410);
    expect((await redeem("x".repeat(43))).statusCode).toBe(410);
    expect((await redeem("short")).statusCode).toBe(410);
    // JSON only, so a form on another site can't post here.
    expect((await app.inject({ method: "POST", url: "/p/portal/redeem", headers: { "content-type": "text/plain" }, payload: "token=x" })).statusCode).toBe(415);

    await expect(portal.commands.invite(as(3, 1), { subject: "client:4" })).rejects.toThrow(/no such record/);
    await expect(portal.queries.access(as(3, 1), { subject: "client:4" })).rejects.toThrow(/no such record/);
    await expect(portal.commands.invite(as(2, 1), { subject: "client:5" })).rejects.toThrow(/no email address/);
    await expect(portal.commands.invite(as(2, 1), { subject: "booking:5" })).rejects.toThrow(/no portal for "booking"/);
    await portal.commands.invite(as(2, 1), { subject: "client:4" });
    await expect(portal.commands.invite(as(2, 1), { subject: "client:4" })).rejects.toThrow(/too many links/);
    // Another org's staff don't see this org's links.
    expect((await portal.queries.access(as(2, 2), { subject: "client:4" })).links).toEqual([]);
  });

  it("keeps no link when it couldn't be sent", async () => {
    const t = createTestHost([
      createPortalServer({
        subjects: { client: { contact: () => ({ email: "a@b.c", name: "A" }), access: () => true } },
        actorOf: () => null,
        deliver: () => {
          throw new Error("mail server down");
        },
        url: () => "/portal",
      }),
    ]);
    const portal = t.host.client(portalContract);
    await expect(portal.commands.invite(t.as(1, 1), { subject: "client:4" })).rejects.toThrow(/mail server down/);
    expect((await portal.queries.access(t.as(1, 1), { subject: "client:4" })).links).toEqual([]);
  });
});

describe("the client's portal", () => {
  it("shows the client what the app and the modules say is theirs, read as the automation account", async () => {
    const { portal, as, sent, redeem, tokenOf, cookieOf, get } = await setup();
    await portal.commands.invite(as(2, 1), { subject: "client:4" });
    const cookie = cookieOf(await redeem(tokenOf(sent[0]!)));
    askedAs = [];

    expect((await get("/me", cookie)).json()).toEqual({ name: "Anna", title: "Studio Praha", language: "en", expiresAt: "2026-12-15T10:00:00.000Z" });
    const items = (await get("/items?language=cs", cookie)).json() as { sections: { key: string; label: string; items: { id: string; source: string }[] }[] };
    expect(items.sections.map((s) => [s.key, s.label, s.items.map((i) => i.id)])).toEqual([
      ["profile", "Váš pes", ["dog"]],
      ["docs.notes", "Poznámky", ["n1"]],
      ["docs.files", "Files", ["7"]],
    ]);
    expect(askedAs).toEqual([{ userId: 9, sessionId: "automation", orgId: 1 }]);
    expect((await get("/items", cookie)).headers["cache-control"]).toBe("no-store");

    const file = await get("/file?source=docs&id=7", cookie);
    expect(file.statusCode).toBe(200);
    expect(file.headers["content-disposition"]).toBe("attachment; filename*=UTF-8''plan.pdf");
    expect(file.headers["x-content-type-options"]).toBe("nosniff");
    expect(file.body).toBe("%PDF");
    expect((await get("/file?source=docs&id=8", cookie)).statusCode).toBe(404);
    expect((await get("/file?source=portal&id=7", cookie)).statusCode).toBe(404);
  });

  it("lists the forms the client was asked to fill in and passes their answers to the source", async () => {
    const { portal, as, sent, redeem, tokenOf, cookieOf, get, app } = await setup();
    expect((await get("/forms")).statusCode).toBe(401);
    await portal.commands.invite(as(2, 1), { subject: "client:4" });
    const cookie = cookieOf(await redeem(tokenOf(sent[0]!)));
    expect((await get("/forms", cookie)).json()).toEqual({
      forms: [{ id: "r1", source: "intake", title: "Intake", due: "2026-12-10", fields: [{ key: "dog", label: "Dog", kind: "text", required: true }] }],
    });
    const submit = (payload: object, headers: Record<string, string> = {}) =>
      app.inject({ method: "POST", url: "/p/portal/forms/submit", headers: { cookie, ...headers }, payload });
    expect((await submit({ source: "intake", id: "r1", answers: {} })).statusCode).toBe(400);
    expect((await submit({ source: "docs", id: "r1", answers: { dog: "Rex" } })).statusCode).toBe(404);
    expect((await submit({ source: "intake", id: "r2", answers: { dog: "Rex" } })).statusCode).toBe(404);
    const form = await app.inject({
      method: "POST",
      url: "/p/portal/forms/submit",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      payload: "source=intake&id=r1&answers=x",
    });
    // Refused before the route runs (Fastify has no parser for it), so nothing reaches the source.
    expect(form.statusCode).toBeGreaterThanOrEqual(400);
    expect(received).toEqual([]);
    expect((await submit({ source: "intake", id: "r1", answers: { dog: "Rex" }, language: "cs" })).json()).toEqual({ ok: true });
    expect(received).toEqual([{ subject: "client:4", id: "r1", answers: { dog: "Rex" }, as: { userId: 9, sessionId: "automation", orgId: 1 } }]);
    expect((await get("/forms", cookie)).json()).toEqual({ forms: [] });
  });

  it("needs a session, which ends on signing out, when staff revoke it, or after a week", async () => {
    const { portal, as, sent, redeem, tokenOf, cookieOf, get, app, tick } = await setup();
    expect((await get("/me")).statusCode).toBe(401);
    expect((await get("/me", "portal_session=forged")).statusCode).toBe(401);

    const signIn = async () => {
      await portal.commands.invite(as(2, 1), { subject: "client:4" });
      return cookieOf(await redeem(tokenOf(sent.at(-1)!)));
    };
    const a = await signIn();
    const out = await app.inject({ method: "POST", url: "/p/portal/logout", headers: { cookie: a }, payload: {} });
    expect(String(out.headers["set-cookie"])).toContain("Max-Age=0");
    expect((await get("/me", a)).statusCode).toBe(401);

    const b = await signIn();
    await portal.commands.invite(as(2, 1), { subject: "client:4" }); // sent, not opened
    expect(await portal.commands.revoke(as(1, 1), { subject: "client:4" })).toEqual({ sessions: 1, links: 1 });
    expect((await get("/me", b)).statusCode).toBe(401);
    expect((await redeem(tokenOf(sent.at(-1)!))).statusCode).toBe(410);

    const c = await signIn();
    tick(7 * 86_400_000);
    expect((await get("/me", c)).statusCode).toBe(401);
  });

  it("offers rules a trigger and an action, and forgets a client on erasure", async () => {
    const { portal, as, sent, redeem, tokenOf } = await setup();
    const catalog = await portal.queries.automation(as(1, 1), { language: "cs" });
    expect(catalog.triggers.map((t) => [t.key, t.label])).toEqual([["entered", "Klient otevře portál"]]);
    expect(catalog.actions[0]).toMatchObject({ key: "invite", params: [{ key: "subject", kind: "ref", ref: "client", required: true }] });
    expect(await portal.commands.automate(as(9, 1), { action: "invite", params: { subject: "client:4" }, payload: {}, language: "cs", ruleId: 1 })).toEqual({
      result: { sentTo: "a***@example.com", expiresAt: "2026-12-08T10:15:00.000Z" },
    });
    expect(sent[0]!.language).toBe("cs");
    await redeem(tokenOf(sent[0]!));

    expect(maskEmail("bob@example.com")).toBe("b***@example.com");
    expect(await privacy.run("erase", as(1, 1), "client", 4)).toEqual([{ module: "portal", result: { removed: 2 } }]);
    expect((await portal.queries.access(as(1, 1), { subject: "client:4" })).links).toEqual([]);
  });
});

describe("portal password mode (client-realm accounts)", () => {
  it("a password caller sees only their subjects; the signed-out page learns where to log in", async () => {
    const { app } = await setup({
      passwordAuth: {
        caller: async (request) => (request.headers["x-client-session"] === "good" ? { userId: 42, sessionId: "client-session-1" } : undefined),
        subjectsOf: async () => [
          { ref: "client:4", orgId: 1 },
          { ref: "client:5", orgId: 1 },
        ],
        loginPath: "/client-login",
      },
    });
    const good = { "x-client-session": "good" };

    expect((await app.inject({ method: "GET", url: "/p/portal/auth-mode" })).json()).toEqual({ passwordLogin: true, loginPath: "/client-login" });
    expect((await app.inject({ method: "GET", url: "/p/portal/me" })).statusCode).toBe(401);

    // Two subjects and no hint: /me answers needsSubject so the client can pick (no default, nothing served yet).
    const pick = await app.inject({ method: "GET", url: "/p/portal/me", headers: good });
    expect(pick.statusCode).toBe(200);
    expect(pick.json()).toMatchObject({
      needsSubject: true,
      passwordLogin: true,
      subjects: [
        { ref: "client:4", name: "Anna" },
        { ref: "client:5", name: "" },
      ],
    });
    const me = await app.inject({ method: "GET", url: "/p/portal/me?subject=client:4", headers: good });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({
      name: "Anna",
      passwordLogin: true,
      subject: "client:4",
      subjects: [
        { ref: "client:4", name: "Anna" },
        { ref: "client:5", name: "" },
      ],
    });
    // Not their subject: 404, and items never reach the source.
    expect((await app.inject({ method: "GET", url: "/p/portal/items?subject=client:99", headers: good })).statusCode).toBe(404);
    const items = await app.inject({ method: "GET", url: "/p/portal/items?subject=client:4", headers: good });
    expect(items.statusCode).toBe(200);
    expect((await items.json()).sections.flatMap((s: { items: unknown[] }) => s.items)).toHaveLength(3);
  });

  it("passwordAuth.access arbitrates beyond membership, and submits are checked as writes", async () => {
    const { app } = await setup({
      passwordAuth: {
        caller: async (request) => (request.headers["x-client-session"] === "good" ? { userId: 42, sessionId: "client-session-1" } : undefined),
        subjectsOf: async () => [{ ref: "client:4", orgId: 1 }],
        loginPath: "/client-login",
        // Reads of one's own subject pass; writes never do.
        access: (_call, ref, mode) => ref.id === "4" && mode === "read",
      },
    });
    const good = { "x-client-session": "good" };
    expect((await app.inject({ method: "GET", url: "/p/portal/me?subject=client:4", headers: good })).statusCode).toBe(200);
    const submit = await app.inject({
      method: "POST",
      url: "/p/portal/forms/submit",
      headers: good,
      payload: { source: "intake", id: "r1", answers: { dog: "Rex" }, subject: "client:4" },
    });
    expect(submit.statusCode).toBe(404);
    expect(received).toEqual([]);
  });

  it("without passwordAuth.access, subjectsOf membership alone decides (the staff subject rule is not consulted)", async () => {
    const { app } = await setup({
      passwordAuth: {
        // UserId 3 is exactly who the subjects.client access rule refuses for staff.
        caller: async (request) => (request.headers["x-client-session"] === "good" ? { userId: 3, sessionId: "client-session-1" } : undefined),
        subjectsOf: async () => [{ ref: "client:4", orgId: 1 }],
        loginPath: "/client-login",
      },
    });
    expect((await app.inject({ method: "GET", url: "/p/portal/me?subject=client:4", headers: { "x-client-session": "good" } })).statusCode).toBe(200);
  });

  it("a password caller can submit a form for their own subject (membership default)", async () => {
    const { app } = await setup({
      passwordAuth: {
        caller: async (request) => (request.headers["x-client-session"] === "good" ? { userId: 42, sessionId: "client-session-1" } : undefined),
        subjectsOf: async () => [{ ref: "client:4", orgId: 1 }],
        loginPath: "/client-login",
      },
    });
    const submit = await app.inject({
      method: "POST",
      url: "/p/portal/forms/submit",
      headers: { "x-client-session": "good" },
      payload: { source: "intake", id: "r1", answers: { dog: "Rex" }, subject: "client:4" },
    });
    expect(submit.statusCode).toBe(200);
    expect(received).toMatchObject([{ subject: "client:4", id: "r1" }]);
    // A form id belonging to another subject never reaches the source as theirs.
    const foreign = await app.inject({
      method: "POST",
      url: "/p/portal/forms/submit",
      headers: { "x-client-session": "good" },
      payload: { source: "intake", id: "r1", answers: { dog: "Rex" }, subject: "client:5" },
    });
    expect(foreign.statusCode).toBe(404);
    expect(received).toHaveLength(1);
  });

  it("an explicit subject hint resolves the password caller even with a link session for another subject", async () => {
    const { app, portal, as, sent, redeem, tokenOf, cookieOf } = await setup({
      passwordAuth: {
        caller: async (request) => (request.headers["x-client-session"] === "good" ? { userId: 42, sessionId: "client-session-1" } : undefined),
        subjectsOf: async () => [{ ref: "client:5", orgId: 1 }],
        loginPath: "/client-login",
      },
    });
    await portal.commands.invite(as(1, 1), { subject: "client:4" });
    const linkCookie = cookieOf(await redeem(tokenOf(sent[0]!)));
    const headers = { cookie: linkCookie, "x-client-session": "good" };
    // No hint: the link session (client:4) wins, as before.
    expect((await app.inject({ method: "GET", url: "/p/portal/me", headers })).json()).toMatchObject({ name: "Anna" });
    // Hint for the password subject: the password caller wins over the leftover link session.
    const hinted = await app.inject({ method: "GET", url: "/p/portal/me?subject=client:5", headers });
    expect(hinted.json()).toMatchObject({ passwordLogin: true, subject: "client:5" });
  });
});
