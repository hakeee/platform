import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import { cookieSecure, hardenApp, listenHost, redactUrl, sessionCookie, trustProxy, webOrigins } from "./index.js";

/** What @fastify/otel (on under devhost) does to every hook and handler: a promise gets one more `then`, anything else stays. */
function instrumentLikeOtel(app: FastifyInstance) {
  const wrap = (fn: (...args: unknown[]) => unknown) =>
    function (this: unknown, ...args: unknown[]) {
      const result = fn.apply(this, args) as { then?: unknown } | undefined;
      return typeof result?.then === "function" ? (result as Promise<unknown>).then((value) => value) : result;
    };
  const addHook = app.addHook.bind(app) as (name: string, fn: (...args: unknown[]) => unknown) => FastifyInstance;
  (app as { addHook: unknown }).addHook = (name: string, fn: (...args: unknown[]) => unknown) => addHook(name, wrap(fn));
  app.addHook("onRoute", (route) => {
    const handler = route.handler as (...args: unknown[]) => unknown;
    route.handler = wrap(handler) as typeof route.handler;
    for (const name of ["preValidation", "onSend"] as const) {
      const hooks = route[name] as unknown;
      if (typeof hooks === "function") (route as unknown as Record<string, unknown>)[name] = wrap(hooks as (...args: unknown[]) => unknown);
    }
  });
}

describe("server kit", () => {
  it("refuses state changes from other sites, except the open public routes, and sets the headers", async () => {
    const app = Fastify();
    hardenApp(app, { origins: ["https://app.example"], secure: true });
    app.post("/m/x", async () => ({ ok: true }));
    app.post("/p/booking", async () => ({ ok: true }));
    app.get("/m/y", async () => ({ ok: true }));
    const post = (url: string, origin?: string) => app.inject({ method: "POST", url, headers: origin ? { origin } : {}, payload: {} });
    expect((await post("/m/x", "https://evil.example")).statusCode).toBe(403);
    expect((await post("/m/x", "null")).statusCode).toBe(403);
    expect((await post("/m/x", "https://app.example")).statusCode).toBe(200);
    expect((await post("/m/x")).statusCode).toBe(200);
    expect((await post("/p/booking", "https://evil.example")).statusCode).toBe(200);
    const res = await app.inject({ method: "GET", url: "/m/y", headers: { origin: "https://evil.example" } });
    expect(res.statusCode).toBe(200);
    expect(res.headers).toMatchObject({
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
      "strict-transport-security": "max-age=15552000",
    });
  });

  // Fastify takes a reply as sent once it's written. An async onSend hook puts that off (with @fastify/otel, as under devhost,
  // by two ticks), and two were enough for a handler that answered without `return reply` to be answered again, a 500 in the
  // traces, and for a hook's refusal to go on to the route.
  it("writes a reply when it's sent, so nothing answers twice", async () => {
    const lines: string[] = [];
    const app = Fastify({ logger: { level: "warn", stream: { write: (line: string) => void lines.push(line) } } });
    instrumentLikeOtel(app);
    hardenApp(app, { origins: ["https://app.example"], secure: true });
    let sentAtOnce: boolean | undefined;
    let ran = false;
    app.post("/m/refuse", async (_request, reply) => {
      reply.code(401).send({ error: "wrong email or password" });
      sentAtOnce = reply.sent;
    });
    app.get(
      "/m/guarded",
      {
        preValidation: async (_request, reply) => {
          reply.code(401).send({ error: "log in" });
          return reply;
        },
      },
      async () => {
        ran = true;
        return { ok: true };
      },
    );
    const refused = await app.inject({ method: "POST", url: "/m/refuse", headers: { origin: "https://app.example" }, payload: {} });
    expect(refused.statusCode).toBe(401);
    expect(refused.headers["x-frame-options"]).toBe("DENY");
    expect(sentAtOnce).toBe(true);
    expect((await app.inject({ method: "GET", url: "/m/guarded" })).statusCode).toBe(401);
    expect(ran).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lines.filter((l) => /already sent|ERR_HTTP_HEADERS_SENT/.test(l))).toEqual([]);
  });

  it("reads the environment", () => {
    expect(webOrigins({ WEB_ORIGIN: "https://a.example, https://b.example" })).toEqual(["https://a.example", "https://b.example"]);
    expect(webOrigins({}, ["http://localhost:5173"])).toEqual(["http://localhost:5173"]);
    expect(cookieSecure({ WEB_ORIGIN: "https://a.example" })).toBe(true);
    expect(cookieSecure({ WEB_ORIGIN: "https://a.example", COOKIE_SECURE: "false" })).toBe(false);
    expect(sessionCookie(true).cookieName).toBe("__Host-session");
    expect(sessionCookie(false).cookieName).toBe("session");
    expect(trustProxy({})).toBe(false);
    expect((trustProxy({ TRUST_PROXY: "1" }) as (a: string, hop: number) => boolean)("x", 0)).toBe(true);
    expect((trustProxy({ TRUST_PROXY: "1" }) as (a: string, hop: number) => boolean)("x", 1)).toBe(false);
    expect(trustProxy({ TRUST_PROXY: "10.0.0.1, 172.16.0.0/12" })).toEqual(["10.0.0.1", "172.16.0.0/12"]);
    expect(listenHost({ NODE_ENV: "production" })).toBe("127.0.0.1");
    expect(listenHost({})).toBe("0.0.0.0");
    expect(redactUrl("/p/calendar/abcdefghijklmnopqrstuvwxyz.ics")).toBe("/p/calendar/[token].ics");
  });
});
