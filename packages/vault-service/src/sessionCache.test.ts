import secureSession from "@fastify/secure-session";
import Fastify, { type FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateDek } from "./crypto/dek.js";
import { createRequireVault } from "./requireVault.js";
import { createSessionCache, sessionCacheInternals } from "./sessionCache.js";
import * as packageIndex from "./index.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("session cache", () => {
  it("hands out a vault handle that never exposes the DEK", () => {
    const cache = createSessionCache(60_000);
    const dek = generateDek();
    sessionCacheInternals(cache).cacheSession("s1", 7, dek);

    const vault = cache.getVault("s1")!;
    expect(vault.userId).toBe(7);

    const reachable = JSON.stringify(vault, (_key, value) => (Buffer.isBuffer(value) || (value && value.type === "Buffer") ? "<<buffer>>" : value));
    expect(reachable).not.toContain("<<buffer>>");
    expect(Object.keys(vault)).not.toContain("dek");
    expect(Object.keys(cache)).not.toContain("getSession");
  });

  it("revokes handed-out handles on lock: scope() refuses and captured scopes can't decrypt", () => {
    const cache = createSessionCache(60_000);
    sessionCacheInternals(cache).cacheSession("s1", 1, generateDek());
    const vault = cache.getVault("s1")!;
    const scope = vault.scope("notes");
    const sealed = scope.encryptString("c", "secret");

    cache.dropSession("s1");
    expect(() => vault.scope("notes")).toThrow(/locked/);
    expect(() => vault.legacy).toThrow(/locked/);
    expect(() => scope.decryptString("c", sealed)).toThrow();
  });

  it("revokes the previous handle when a session id is overwritten", () => {
    const cache = createSessionCache(60_000);
    const { cacheSession } = sessionCacheInternals(cache);
    cacheSession("s1", 1, generateDek());
    const first = cache.getVault("s1")!;
    cacheSession("s1", 2, generateDek());
    expect(() => first.scope("notes")).toThrow(/locked/);
    expect(cache.getVault("s1")!.userId).toBe(2);
  });

  it("doesn't export raw session access from the package", () => {
    expect(packageIndex).not.toHaveProperty("sessionCacheInternals");
  });

  it("gives the same scope the same keys across handles in one session", () => {
    const cache = createSessionCache(60_000);
    sessionCacheInternals(cache).cacheSession("s1", 1, generateDek());
    const sealed = cache.getVault("s1")!.scope("notes").encryptString("c", "x");
    expect(cache.getVault("s1")!.scope("notes").decryptString("c", sealed)).toBe("x");
  });

  it("locks after the idle timeout; vault reads extend it, status peeks don't", () => {
    vi.useFakeTimers();
    const cache = createSessionCache(1_000);
    sessionCacheInternals(cache).cacheSession("s1", 1, generateDek());

    vi.advanceTimersByTime(800);
    expect(cache.isUnlocked("s1")).toBe(true); // peek: does NOT extend (still expires t=1000)
    vi.advanceTimersByTime(100);
    expect(cache.getVault("s1")).toBeDefined(); // extends to t=1900
    vi.advanceTimersByTime(800);
    expect(cache.isUnlocked("s1")).toBe(true); // peek again, no extension
    vi.advanceTimersByTime(201); // t=1901: past the extended expiry
    expect(cache.getVault("s1")).toBeUndefined();
  });

  it("peekVault hands out a working vault without extending the idle timeout", () => {
    vi.useFakeTimers();
    const cache = createSessionCache(1_000);
    sessionCacheInternals(cache).cacheSession("s1", 1, generateDek());

    // A heartbeat every 100 ms, as module-host's live sockets do: it can use the vault, but isn't the person being active.
    for (let i = 0; i < 9; i++) {
      vi.advanceTimersByTime(100);
      const scope = cache.peekVault("s1")!.scope("notes");
      expect(scope.decryptString("c", scope.encryptString("c", "x"))).toBe("x");
    }
    vi.advanceTimersByTime(101); // t=1001
    expect(cache.peekVault("s1")).toBeUndefined();
    expect(cache.isUnlocked("s1")).toBe(false);
  });

  it("locks at the absolute cap even if reads keep extending the idle timeout", () => {
    vi.useFakeTimers();
    const cache = createSessionCache(1_000, 2_500);
    sessionCacheInternals(cache).cacheSession("s1", 1, generateDek());
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(500);
      expect(cache.getVault("s1")).toBeDefined();
    }
    // t=2500: at the cap boundary the next read locks.
    vi.advanceTimersByTime(501);
    expect(cache.getVault("s1")).toBeUndefined();
  });

  it("lists unlocked sessions without extending their idle timeout", () => {
    vi.useFakeTimers();
    const cache = createSessionCache(1_000);
    sessionCacheInternals(cache).cacheSession("s1", 1, generateDek());
    sessionCacheInternals(cache).cacheSession("s2", 2, generateDek());
    vi.advanceTimersByTime(600);
    expect(cache.unlockedSessions()).toEqual([
      { userId: 1, sessionId: "s1" },
      { userId: 2, sessionId: "s2" },
    ]);
    vi.advanceTimersByTime(500); // listing didn't extend them
    expect(cache.unlockedSessions()).toEqual([]);
  });

  it("refuses foreign objects as a cache", () => {
    expect(() => sessionCacheInternals({} as never)).toThrow();
  });
});

describe("requireVault", () => {
  async function appWith(lockedStatus?: number) {
    const cache = createSessionCache(60_000);
    const app = Fastify();
    app.register(secureSession, { key: randomBytes(32), cookie: { path: "/" } });
    const requireVault = createRequireVault(cache, lockedStatus ? { lockedStatus } : {});
    app.post("/unlock", async (request) => {
      (request.session as unknown as { set(k: string, v: string): void }).set("id", "sid");
      sessionCacheInternals(cache).cacheSession("sid", 3, generateDek());
      return {};
    });
    app.get("/secret", async (request, reply) => {
      const unlocked = requireVault(request, reply);
      if (!unlocked) return;
      const notes = unlocked.vault.scope<"note.body">("notes");
      return { userId: unlocked.userId, sessionId: unlocked.sessionId, ok: notes.decryptString("note.body", notes.encryptString("note.body", "hi")) };
    });
    await app.ready();
    return app;
  }

  it("replies 423 while locked, and returns the vault once unlocked", async () => {
    const app = await appWith();
    expect((await app.inject({ method: "GET", url: "/secret" })).statusCode).toBe(423);

    const unlock = await app.inject({ method: "POST", url: "/unlock" });
    const cookie = unlock.headers["set-cookie"] as string;
    const res = await app.inject({ method: "GET", url: "/secret", headers: { cookie } });
    expect(res.json()).toEqual({ userId: 3, sessionId: "sid", ok: "hi" });
  });

  it("with a db, refuses a disabled account's session and a vault cached for another user", async () => {
    const Database = (await import("better-sqlite3")).default;
    const { drizzle } = await import("drizzle-orm/better-sqlite3");
    const { migrateVaultService } = await import("./migrate.js");
    const { user } = await import("./schema.js");
    const db = drizzle(new Database(":memory:"));
    migrateVaultService(db);
    const [me] = db.insert(user).values({ displayName: "Me", email: "me@example.com", createdAt: new Date() }).returning().all();

    const cache = createSessionCache(60_000);
    const app = Fastify();
    app.register(secureSession, { key: randomBytes(32), cookie: { path: "/" } });
    const requireVault = createRequireVault(cache, { db });
    const setSession = (request: FastifyRequest) => {
      const s = request.session as unknown as { set(k: string, v: string): void };
      s.set("id", "sid");
      s.set("authUserId", String(me!.id));
      s.set("loginAt", String(Date.now()));
    };
    app.post("/unlock-mine", async (request) => {
      setSession(request);
      sessionCacheInternals(cache).cacheSession("sid", me!.id, generateDek());
      return {};
    });
    app.post("/unlock-other", async (request) => {
      setSession(request);
      sessionCacheInternals(cache).cacheSession("sid", me!.id + 100, generateDek());
      return {};
    });
    app.get("/secret", async (request, reply) => {
      const unlocked = requireVault(request, reply);
      if (!unlocked) return;
      return { userId: unlocked.userId };
    });
    await app.ready();
    const cookieOf = (res: Awaited<ReturnType<typeof app.inject>>) => res.headers["set-cookie"] as string;

    // Another user's vault cached under this session id: not served.
    const other = await app.inject({ method: "POST", url: "/unlock-other" });
    expect((await app.inject({ method: "GET", url: "/secret", headers: { cookie: cookieOf(other) } })).statusCode).toBe(423);

    // Own vault: served while the login is live...
    const mine = await app.inject({ method: "POST", url: "/unlock-mine" });
    const cookie = cookieOf(mine);
    expect((await app.inject({ method: "GET", url: "/secret", headers: { cookie } })).json()).toEqual({ userId: me!.id });

    // ...and refused (cache dropped) once the account is disabled.
    db.update(user).set({ disabledAt: new Date() }).run();
    expect((await app.inject({ method: "GET", url: "/secret", headers: { cookie } })).statusCode).toBe(423);
    expect(cache.getVault("sid")).toBeUndefined();
  });

  it("uses a custom locked status", async () => {
    const app = await appWith(404);
    expect((await app.inject({ method: "GET", url: "/secret" })).statusCode).toBe(404);
  });

  it("tells listeners about unlocks, locks and idle timeouts", () => {
    vi.useFakeTimers();
    try {
      const cache = createSessionCache(1000);
      const changes: unknown[] = [];
      const off = cache.onChange((c) => changes.push(c));
      const { cacheSession } = sessionCacheInternals(cache);

      cacheSession("s1", 1, generateDek());
      cache.dropSession("s1");
      cache.dropSession("s1"); // already gone: no second event
      cacheSession("s2", 2, generateDek());
      vi.advanceTimersByTime(1001);
      expect(cache.isUnlocked("s2")).toBe(false);
      off();
      cacheSession("s3", 3, generateDek());

      expect(changes).toEqual([
        { sessionId: "s1", userId: 1, unlocked: true },
        { sessionId: "s1", userId: 1, unlocked: false },
        { sessionId: "s2", userId: 2, unlocked: true },
        { sessionId: "s2", userId: 2, unlocked: false },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
