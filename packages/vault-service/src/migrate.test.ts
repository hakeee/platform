import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { getTableConfig, type SQLiteTable } from "drizzle-orm/sqlite-core";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VAULT_SERVICE_MIGRATIONS_TABLE, migrateVaultService } from "./migrate.js";
import { user, userIdentity, vaultUnlockMethod } from "./schema.js";

const tables: SQLiteTable[] = [user, userIdentity, vaultUnlockMethod];

function openMemoryDb() {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  return { sqlite, db: drizzle(sqlite) };
}

type ColumnInfo = { name: string; notnull: number; pk: number };

function columnsOf(sqlite: Database.Database, table: string) {
  return (sqlite.pragma(`table_info(${table})`) as ColumnInfo[])
    .map((c) => ({ name: c.name, notNull: c.notnull === 1 || c.pk === 1, primaryKey: c.pk === 1 }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function trackedCount(sqlite: Database.Database, table: string) {
  return (sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

describe("migrateVaultService", () => {
  it("creates every table in schema.ts with exactly the columns schema.ts declares", () => {
    // The drift guard: if schema.ts changes without `pnpm generate`, the
    // migrated database no longer matches what the code expects.
    const { sqlite, db } = openMemoryDb();
    migrateVaultService(db);

    for (const table of tables) {
      const config = getTableConfig(table);
      const expected = config.columns.map((c) => ({ name: c.name, notNull: c.notNull, primaryKey: c.primary })).sort((a, b) => a.name.localeCompare(b.name));
      expect(columnsOf(sqlite, config.name), config.name).toEqual(expected);

      const uniqueColumns = [
        ...config.columns.filter((c) => c.isUnique).map((c) => c.name),
        // Table-level unique indexes contribute their columns too (expression indexes contribute none).
        ...config.indexes
          .filter((i) => i.config.unique)
          .flatMap((i) => i.config.columns.map((c) => ("name" in c ? c.name : undefined)))
          .filter((n) => n !== undefined),
      ];
      const indexList = sqlite.pragma(`index_list(${config.name})`) as { name: string; unique: number }[];
      const uniqueIndexes = indexList
        .filter((i) => i.unique === 1 && !i.name.startsWith("sqlite_autoindex"))
        // Expression indexes (e.g. lower(email)) have no plain column entries (cid -2, name null).
        .flatMap((i) => (sqlite.pragma(`index_info(${i.name})`) as { name: string | null }[]).map((c) => c.name).filter((n) => n !== null));
      expect(uniqueIndexes.sort(), `${config.name} unique columns`).toEqual(uniqueColumns.sort());
      for (const index of config.indexes) {
        expect(
          indexList.map((i) => i.name),
          `${config.name} index ${index.config.name}`,
        ).toContain(index.config.name);
      }
    }
  });

  it("is a no-op when run again", () => {
    const { sqlite, db } = openMemoryDb();
    migrateVaultService(db);
    const applied = trackedCount(sqlite, VAULT_SERVICE_MIGRATIONS_TABLE);
    migrateVaultService(db);
    expect(trackedCount(sqlite, VAULT_SERVICE_MIGRATIONS_TABLE)).toBe(applied);
  });

  it("adopts a database whose app already created these tables, keeping its rows", () => {
    // The exact DDL Ebba's own migrations produced before this package
    // owned its schema (Ebba 0000 + 0004's two ALTERs, in that order).
    const { sqlite, db } = openMemoryDb();
    sqlite.exec(`
      CREATE TABLE \`user\` (
        \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
        \`display_name\` text NOT NULL,
        \`email\` text NOT NULL,
        \`created_at\` integer NOT NULL
      );
      CREATE UNIQUE INDEX \`user_email_unique\` ON \`user\` (\`email\`);
      CREATE TABLE \`user_identity\` (
        \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
        \`user_id\` integer NOT NULL,
        \`provider\` text NOT NULL,
        \`issuer\` text,
        \`subject\` text,
        \`password_hash\` text,
        FOREIGN KEY (\`user_id\`) REFERENCES \`user\`(\`id\`) ON UPDATE no action ON DELETE no action
      );
      CREATE TABLE \`vault_unlock_method\` (
        \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
        \`user_id\` integer NOT NULL,
        \`method\` text NOT NULL,
        \`label\` blob,
        \`wrapped_dek\` blob NOT NULL,
        \`kdf_salt\` blob,
        \`kdf_params\` text,
        \`credential_id\` text,
        \`prf_salt\` blob,
        \`created_at\` integer NOT NULL,
        \`last_used_at\` integer,
        FOREIGN KEY (\`user_id\`) REFERENCES \`user\`(\`id\`) ON UPDATE no action ON DELETE no action
      );
      ALTER TABLE \`vault_unlock_method\` ADD \`public_key\` blob;
      ALTER TABLE \`vault_unlock_method\` ADD \`counter\` integer;
      INSERT INTO user (display_name, email, created_at) VALUES ('Existing', 'existing@example.com', 1);
    `);

    migrateVaultService(db);

    expect(sqlite.prepare("SELECT email FROM user").all()).toEqual([{ email: "existing@example.com" }]);
    expect(trackedCount(sqlite, VAULT_SERVICE_MIGRATIONS_TABLE)).toBeGreaterThan(0);
    for (const table of tables) {
      const config = getTableConfig(table);
      expect(
        columnsOf(sqlite, config.name)
          .map((c) => c.name)
          .sort(),
      ).toEqual(config.columns.map((c) => c.name).sort());
    }
  });

  it("upgrades a populated legacy database without losing rows", () => {
    // The pre-sessions/pre-epoch schema (as adopted above), now with real rows in
    // every table: migration must preserve them and backfill new columns' defaults.
    const { sqlite, db } = openMemoryDb();
    sqlite.exec(`
      CREATE TABLE \`user\` (
        \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
        \`display_name\` text NOT NULL,
        \`email\` text NOT NULL,
        \`created_at\` integer NOT NULL
      );
      CREATE UNIQUE INDEX \`user_email_unique\` ON \`user\` (\`email\`);
      CREATE TABLE \`user_identity\` (
        \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
        \`user_id\` integer NOT NULL,
        \`provider\` text NOT NULL,
        \`issuer\` text,
        \`subject\` text,
        \`password_hash\` text,
        FOREIGN KEY (\`user_id\`) REFERENCES \`user\`(\`id\`) ON UPDATE no action ON DELETE no action
      );
      CREATE TABLE \`vault_unlock_method\` (
        \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
        \`user_id\` integer NOT NULL,
        \`method\` text NOT NULL,
        \`label\` blob,
        \`wrapped_dek\` blob NOT NULL,
        \`kdf_salt\` blob,
        \`kdf_params\` text,
        \`credential_id\` text,
        \`prf_salt\` blob,
        \`created_at\` integer NOT NULL,
        \`last_used_at\` integer,
        FOREIGN KEY (\`user_id\`) REFERENCES \`user\`(\`id\`) ON UPDATE no action ON DELETE no action
      );
      ALTER TABLE \`vault_unlock_method\` ADD \`public_key\` blob;
      ALTER TABLE \`vault_unlock_method\` ADD \`counter\` integer;
      INSERT INTO user (display_name, email, created_at) VALUES ('Existing', 'existing@example.com', 1);
      INSERT INTO user_identity (user_id, provider, password_hash) VALUES (1, 'local', 'hash-1');
      INSERT INTO vault_unlock_method (user_id, method, wrapped_dek, credential_id, public_key, created_at)
        VALUES (1, 'passkey', X'DEADBEEF', 'cred-1', X'01', 2);
    `);

    migrateVaultService(db);

    expect(sqlite.prepare("SELECT email, devices_epoch FROM user").get()).toEqual({ email: "existing@example.com", devices_epoch: 0 });
    expect(sqlite.prepare("SELECT provider, password_hash FROM user_identity").get()).toEqual({ provider: "local", password_hash: "hash-1" });
    const method = sqlite.prepare("SELECT credential_id, hex(wrapped_dek) AS dek FROM vault_unlock_method").get() as { credential_id: string; dek: string };
    expect(method).toEqual({ credential_id: "cred-1", dek: "DEADBEEF" });
    // The session registry the newer migrations add (sid included) is there and empty.
    expect(sqlite.prepare("SELECT count(*) AS n FROM user_session").get()).toEqual({ n: 0 });
    expect(columnsOf(sqlite, "user_session").map((c) => c.name)).toContain("sid");
  });

  it("keeps its own history separate from the consuming app's migrations", () => {
    // A consumer's migrations folder, shaped like drizzle-kit's output,
    // with a table referencing user.id.
    const folder = mkdtempSync(join(tmpdir(), "vault-service-consumer-"));
    mkdirSync(join(folder, "meta"));
    writeFileSync(
      join(folder, "meta/_journal.json"),
      JSON.stringify({
        version: "7",
        dialect: "sqlite",
        entries: [{ idx: 0, version: "6", when: 1, tag: "0000_app", breakpoints: true }],
      }),
    );
    writeFileSync(join(folder, "0000_app.sql"), "CREATE TABLE `note` (`id` integer PRIMARY KEY, `user_id` integer NOT NULL REFERENCES `user`(`id`));");

    const { sqlite, db } = openMemoryDb();
    migrateVaultService(db);
    migrate(db, { migrationsFolder: folder });

    expect(trackedCount(sqlite, "__drizzle_migrations")).toBe(1);
    const ownApplied = trackedCount(sqlite, VAULT_SERVICE_MIGRATIONS_TABLE);
    migrateVaultService(db);
    expect(trackedCount(sqlite, VAULT_SERVICE_MIGRATIONS_TABLE)).toBe(ownApplied);

    sqlite.prepare("INSERT INTO user (display_name, email, created_at) VALUES ('A', 'a@example.com', 1)").run();
    sqlite.prepare("INSERT INTO note (user_id) VALUES (1)").run();
    expect(() => sqlite.prepare("INSERT INTO note (user_id) VALUES (999)").run()).toThrow(/FOREIGN KEY/);
  });
});
