import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { describe, expect, it } from "vitest";
import { createAccountStore } from "./accounts.js";
import { migrateVaultService } from "./migrate.js";

function setup() {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite);
  migrateVaultService(db);
  // An app table pointing at the user, which erasure must keep valid.
  sqlite.exec("CREATE TABLE work (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES user(id))");
  const dropped: number[] = [];
  const accounts = createAccountStore(db, { sessionCache: { dropUser: (id: number) => dropped.push(id) } as never });
  return { sqlite, accounts, dropped };
}

describe("account export (DSAR)", () => {
  it("returns the person's record without any credential material", async () => {
    const { sqlite, accounts } = setup();
    const created = await accounts.create({ email: "t@example.com", password: "pw123456", displayName: "Tereza" });
    if (!("id" in created)) throw new Error("not created");
    const id = created.id;
    const { token } = accounts.apiTokens.create(id, { name: "ci" });
    accounts.issueEmailToken(id, "change-email", { newEmail: "new@example.com" });
    sqlite
      .prepare("INSERT INTO vault_unlock_method (user_id, method, wrapped_dek, credential_id, created_at) VALUES (?, 'passkey', x'00', 'cred-1', 0)")
      .run(id);
    sqlite.prepare("INSERT INTO auth_attempt_bucket (bucket, key, count, reset_at) VALUES ('login-account', 't@example.com', 3, 0)").run();

    const exported = await accounts.export(id);
    expect(exported).not.toHaveProperty("error");
    const record = exported as {
      user: { email: string; displayName: string };
      identities: { provider: string; hasPassword: boolean }[];
      unlockMethods: { method: string; credentialId: string }[];
      apiTokens: { name: string }[];
      emailTokens: { kind: string; newEmail: string }[];
      attemptBuckets: { bucket: string; count: number }[];
    };
    expect(record.user).toMatchObject({ email: "t@example.com", displayName: "Tereza" });
    expect(record.identities).toEqual([expect.objectContaining({ provider: "local", hasPassword: true })]);
    expect(record.unlockMethods).toEqual([expect.objectContaining({ method: "passkey", credentialId: "cred-1" })]);
    expect(record.apiTokens).toEqual([expect.objectContaining({ name: "ci" })]);
    expect(record.emailTokens).toEqual([expect.objectContaining({ kind: "change-email", newEmail: "new@example.com" })]);
    expect(record.attemptBuckets).toEqual([expect.objectContaining({ bucket: "login-account", count: 3 })]);

    // Nothing a leak could replay: no token secret, no password hash, no wrapped key.
    const json = JSON.stringify(exported);
    const passwordHash = (sqlite.prepare("SELECT password_hash AS h FROM user_identity WHERE user_id = ?").get(id) as { h: string }).h;
    expect(json).not.toContain(token);
    expect(json).not.toContain(passwordHash);
    expect(json).not.toContain("wrapped_dek");
    expect(await accounts.export(999)).toEqual({ error: "not-found" });
  });
});

describe("account erasure", () => {
  it("only erases a disabled account, keeps the row, and removes logins and vault keys", async () => {
    const { sqlite, accounts, dropped } = setup();
    const created = await accounts.create({ email: "t@example.com", password: "pw123456", displayName: "Tereza" });
    if (!("id" in created)) throw new Error("not created");
    const id = created.id;
    sqlite.prepare("INSERT INTO vault_unlock_method (user_id, method, wrapped_dek, created_at) VALUES (?, 'password', x'00', 0)").run(id);
    sqlite.prepare("INSERT INTO work (user_id) VALUES (?)").run(id);

    expect(await accounts.erase(id)).toEqual({ error: "not-disabled" });
    expect(await accounts.erase(999)).toEqual({ error: "not-found" });
    await accounts.disable(id);
    expect(await accounts.erase(id, { displayName: "Former trainer #2" })).toEqual({ ok: true });

    expect(sqlite.prepare("SELECT display_name AS name, email FROM user WHERE id = ?").get(id)).toEqual({
      name: "Former trainer #2",
      email: `erased-${id}@erased.invalid`,
    });
    expect(sqlite.prepare("SELECT count(*) AS n FROM user_identity WHERE user_id = ?").get(id)).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT count(*) AS n FROM vault_unlock_method WHERE user_id = ?").get(id)).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT count(*) AS n FROM work WHERE user_id = ?").get(id)).toEqual({ n: 1 }); // history still points at the row
    expect(dropped).toContain(id); // unlocked vaults are dropped from memory
    // The email is free again for a new account.
    expect(await accounts.create({ email: "t@example.com", password: "pw123456", displayName: "New" })).toHaveProperty("id");
    // Erasure is terminal: the erased id can't be brought back by enable or a fresh invite.
    expect(await accounts.enable(id)).toEqual({ error: "erased" });
    expect(await accounts.reinvite(id)).toEqual({ error: "erased" });
    expect((await accounts.list()).find((u) => u.id === id)).toMatchObject({ erased: true, emailVerified: false });
  });
});
