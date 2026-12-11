import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { decryptField } from "../crypto/aes.js";
import { migrateVaultService } from "../migrate.js";
import { user, userMfaFactor } from "../schema.js";
import { createMfaStore } from "./mfa.js";
import { base32Decode, generateTotpSecret, totpCode, totpStep } from "./totp.js";

const OLD_KEY = Buffer.alloc(32, 1);
const NEW_KEY = Buffer.alloc(32, 2);

function setup() {
  const db = drizzle(new Database(":memory:"));
  migrateVaultService(db);
  const [created] = db.insert(user).values({ displayName: "Test", email: "me@example.com", createdAt: new Date() }).returning().all();
  return { db, userId: created!.id };
}

describe("createMfaStore key rotation", () => {
  it("verifies a TOTP secret made under the old key and re-encrypts it under the new one", () => {
    const { db, userId } = setup();
    const secret = generateTotpSecret();
    const code = () => totpCode(base32Decode(secret), totpStep(Date.now()));

    const oldStore = createMfaStore(db, OLD_KEY);
    oldStore.addTotp(userId, secret, null, totpStep(Date.now()) - 1);

    // The new key alone can't read it yet.
    expect(createMfaStore(db, NEW_KEY).verifyTotp(userId, code())).toBe(false);

    // With the old key listed as previous, verification works — and rotates the secret.
    const rotating = createMfaStore(db, NEW_KEY, [OLD_KEY]);
    expect(rotating.verifyTotp(userId, code())).toBe(true);

    const [row] = db.select().from(userMfaFactor).where(eq(userMfaFactor.userId, userId)).all();
    expect(row!.secret).toBeDefined();
    expect(decryptField(NEW_KEY, row!.secret!).toString("utf8")).toBe(secret);
    expect(() => decryptField(OLD_KEY, row!.secret!)).toThrow();

    // And the new key alone verifies from here on (next step's code).
    expect(createMfaStore(db, NEW_KEY).verifyTotp(userId, totpCode(base32Decode(secret), totpStep(Date.now()) + 1))).toBe(true);
  });

  it("accepts recovery codes made under the old key while it is listed, and rejects bad key lengths", () => {
    const { db, userId } = setup();
    const codes = createMfaStore(db, OLD_KEY).newRecoveryCodes(userId);

    expect(createMfaStore(db, NEW_KEY).useRecoveryCode(userId, codes[0]!)).toBe(false);
    const rotating = createMfaStore(db, NEW_KEY, [OLD_KEY]);
    expect(rotating.useRecoveryCode(userId, codes[1]!)).toBe(true);
    expect(rotating.useRecoveryCode(userId, codes[1]!)).toBe(false); // spent

    expect(() => createMfaStore(db, Buffer.alloc(16))).toThrow(/32 bytes/);
    expect(() => createMfaStore(db, NEW_KEY, [Buffer.alloc(16)])).toThrow(/32 bytes/);
  });

  it("still accepts legacy plain-sha256 recovery hashes (pre-HMAC rows)", () => {
    const { db, userId } = setup();
    const code = "legacy-code-1";
    const legacyHash = createHash("sha256").update(code.replace(/-/g, "")).digest("hex");
    db.insert(userMfaFactor)
      .values({ userId, kind: "recovery", label: null, codes: JSON.stringify([legacyHash]), createdAt: new Date() })
      .run();
    const store = createMfaStore(db, NEW_KEY);
    expect(store.useRecoveryCode(userId, code)).toBe(true);
    expect(store.useRecoveryCode(userId, code)).toBe(false);
  });
});
