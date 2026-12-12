import { describe, expect, it } from "vitest";
import { createAttemptLimiter, createDbAttemptLimiter, ipBucket } from "./attemptLimiter.js";

describe("attempt limiter", () => {
  it("blocks a key after too many failures, until the window passes", () => {
    let t = 0;
    const limiter = createAttemptLimiter({ max: 3, windowMs: 60_000 }, () => t);
    for (let i = 0; i < 3; i++) {
      expect(limiter.blockedFor("a")).toBe(0);
      limiter.fail("a");
    }
    expect(limiter.blockedFor("a")).toBe(60);
    expect(limiter.blockedFor("b")).toBe(0);
    t = 60_000;
    expect(limiter.blockedFor("a")).toBe(0);
  });

  it("forgets a key on success", () => {
    const limiter = createAttemptLimiter({ max: 2, windowMs: 60_000 });
    limiter.fail("a");
    limiter.fail("a");
    expect(limiter.blockedFor("a")).toBeGreaterThan(0);
    limiter.clear("a");
    expect(limiter.blockedFor("a")).toBe(0);
  });

  it("says when a failure starts a block", () => {
    const limiter = createAttemptLimiter({ max: 2, windowMs: 60_000 });
    expect(limiter.fail("a")).toBe(false);
    expect(limiter.fail("a")).toBe(true);
    expect(limiter.fail("a")).toBe(false);
  });

  it("escalating: each block lasts twice as long, up to the cap, and a quiet day resets it", () => {
    let t = 0;
    const limiter = createAttemptLimiter({ max: 2, windowMs: 60_000, escalate: { maxBlockMs: 240_000 } }, () => t);
    const block = () => {
      limiter.fail("a");
      limiter.fail("a");
      const seconds = limiter.blockedFor("a");
      t += seconds * 1000;
      return seconds;
    };
    expect([block(), block(), block(), block()]).toEqual([60, 120, 240, 240]);
    t += 25 * 60 * 60_000;
    expect(block()).toBe(60);
    limiter.clear("a");
    expect(block()).toBe(60);
  });
});

describe("ipBucket", () => {
  it("keeps IPv4 addresses (plain or mapped) and counts IPv6 by /64", () => {
    expect(ipBucket("203.0.113.7")).toBe("203.0.113.7");
    expect(ipBucket("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(ipBucket("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(ipBucket("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(ipBucket("2001:0db8:0001:0002:ffff::9")).toBe("2001:db8:1:2::/64");
    expect(ipBucket("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipBucket("::1")).toBe("0:0:0:0::/64");
    expect(ipBucket("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(ipBucket("not an ip")).toBe("not an ip");
  });
});

describe("createDbAttemptLimiter", () => {
  it("counts, blocks, escalates and clears like the in-memory one — across instances (a restart)", async () => {
    const Database = (await import("better-sqlite3")).default;
    const { drizzle } = await import("drizzle-orm/better-sqlite3");
    const { migrateVaultService } = await import("./migrate.js");
    const db = drizzle(new Database(":memory:"));
    migrateVaultService(db);

    let t = 1_000_000;
    const now = () => t;
    const limit = { max: 3, windowMs: 60_000, escalate: { maxBlockMs: 3_600_000 } };
    const first = createDbAttemptLimiter(db, "test", limit, now);
    expect(first.fail("a")).toBe(false);
    expect(first.fail("a")).toBe(false);
    expect(first.fail("a")).toBe(true);
    expect(first.blockedFor("a")).toBe(60);

    // A new instance over the same db (the process restarted) still sees the block.
    const restarted = createDbAttemptLimiter(db, "test", limit, now);
    expect(restarted.blockedFor("a")).toBe(60);
    // Another bucket name does not share keys.
    expect(createDbAttemptLimiter(db, "other", limit, now).blockedFor("a")).toBe(0);

    // Escalation survives too: next block after the window is twice as long.
    t += 61_000;
    restarted.fail("a");
    restarted.fail("a");
    expect(restarted.fail("a")).toBe(true);
    expect(restarted.blockedFor("a")).toBe(120);

    restarted.clear("a");
    expect(restarted.blockedFor("a")).toBe(0);
    restarted.fail("a");
    restarted.fail("a");
    expect(restarted.fail("a")).toBe(true);
    expect(restarted.blockedFor("a")).toBe(60); // cleared strikes: back to the base window
  });
});

describe("createDbAttemptLimiter corners", () => {
  it("max 1 escalates on the very first failure", async () => {
    const Database = (await import("better-sqlite3")).default;
    const { drizzle } = await import("drizzle-orm/better-sqlite3");
    const { migrateVaultService } = await import("./migrate.js");
    const db = drizzle(new Database(":memory:"));
    migrateVaultService(db);
    const limiter = createDbAttemptLimiter(db, "one-shot", { max: 1, windowMs: 60_000, escalate: { maxBlockMs: 3_600_000 } }, () => 5_000_000);
    expect(limiter.fail("k")).toBe(true);
    expect(limiter.blockedFor("k")).toBe(60);
    expect(limiter.fail("k")).toBe(false); // already at max: not a fresh block
  });

  it("two instances over one db alternate to exact counts (no per-instance cache)", async () => {
    const Database = (await import("better-sqlite3")).default;
    const { drizzle } = await import("drizzle-orm/better-sqlite3");
    const { migrateVaultService } = await import("./migrate.js");
    const db = drizzle(new Database(":memory:"));
    migrateVaultService(db);
    const limit = { max: 3, windowMs: 60_000 };
    const a = createDbAttemptLimiter(db, "shared", limit, () => 7_000_000);
    const b = createDbAttemptLimiter(db, "shared", limit, () => 7_000_000);
    expect(a.fail("k")).toBe(false);
    expect(b.fail("k")).toBe(false);
    expect(a.blockedFor("k")).toBe(0);
    expect(b.fail("k")).toBe(true); // the third failure overall, whichever instance
    expect(a.blockedFor("k")).toBe(60);
    a.clear("k");
    expect(b.blockedFor("k")).toBe(0);
    expect(b.fail("k")).toBe(false);
    expect(a.fail("k")).toBe(false);
    expect(a.fail("k")).toBe(true);
  });

  it("non-escalating limiter counts and blocks like the escalating one", async () => {
    const Database = (await import("better-sqlite3")).default;
    const { drizzle } = await import("drizzle-orm/better-sqlite3");
    const { migrateVaultService } = await import("./migrate.js");
    const db = drizzle(new Database(":memory:"));
    migrateVaultService(db);
    const limiter = createDbAttemptLimiter(db, "plain", { max: 3, windowMs: 60_000 }, () => 5_000_000);
    expect(limiter.fail("k")).toBe(false);
    expect(limiter.fail("k")).toBe(false);
    expect(limiter.fail("k")).toBe(true);
    expect(limiter.blockedFor("k")).toBe(60);
    expect(limiter.fail("k")).toBe(false);
  });
});
