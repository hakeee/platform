import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { cookieSecure, hardenApp, listenHost, redactUrl, sessionCookie, trustProxy, webOrigins } from "./index.js";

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
