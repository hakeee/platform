import { describe, expect, it } from "vitest";
import { hash } from "@node-rs/argon2";
import { hashPassword, needsRehash, verifyPasswordHash } from "./password.js";
import { isCommonPassword, passwordPolicyProblem } from "./passwordPolicy.js";

describe("hashPassword / verifyPasswordHash", () => {
  it("verifies the correct password", async () => {
    const hash = await hashPassword("correct-password");

    expect(await verifyPasswordHash(hash, "correct-password")).toBe(true);
  });

  it("rejects the wrong password", async () => {
    const hash = await hashPassword("correct-password");

    expect(await verifyPasswordHash(hash, "wrong-password")).toBe(false);
  });

  it("produces a different hash each time (random salt)", async () => {
    const first = await hashPassword("same-password");
    const second = await hashPassword("same-password");

    expect(first).not.toBe(second);
  });

  it("flags hashes made below today's parameters for rehash-on-login", async () => {
    const weak = await hash("correct-password", { memoryCost: 1024, timeCost: 1, parallelism: 1 });
    expect(needsRehash(weak)).toBe(true);
    expect(needsRehash(await hashPassword("correct-password"))).toBe(false);
    expect(needsRehash("not-a-phc-string")).toBe(false);
  });
});

describe("password policy", () => {
  it("refuses the built-in common list, case-insensitively", async () => {
    expect(isCommonPassword("Password123")).toBe(true);
    expect(isCommonPassword("correct horse battery staple")).toBe(false);
    expect(await passwordPolicyProblem("password123", undefined, "password")).toMatch(/too commonly used/);
    expect(await passwordPolicyProblem("a perfectly fine passphrase", undefined, "passphrase")).toBeUndefined();
  });

  it("enforces a configurable minimum, naming it in the message", async () => {
    expect(await passwordPolicyProblem("shorty", { minLength: 12 }, "password")).toBe("choose a password of at least 12 characters");
    expect(await passwordPolicyProblem("shorty", undefined, "password")).toMatch(/at least 8/);
  });

  it("runs an app-supplied breached checker in addition to the list", async () => {
    const policy = { breached: async (pw: string) => pw === "hunter2-hunter2" };
    expect(await passwordPolicyProblem("hunter2-hunter2", policy, "password")).toMatch(/data breaches/);
    expect(await passwordPolicyProblem("password123", policy, "password")).toMatch(/too commonly used/);
    expect(await passwordPolicyProblem("a perfectly fine passphrase", policy, "password")).toBeUndefined();
  });
});
