/**
 * The server's commands, by name: what an install runs as `<app> <command>` (nix/module.nix), on its settings and database.
 *
 *   create-root <email> <name> --company "<company>"   the first account and its company
 *   reset-mfa <email>        their two-step login; for root, whom nobody can help on the Access page
 *   reset-password <email>   a new login password, asked for on the terminal
 *   backup <file>            a checked copy of the database while the server runs
 *   migrate                  brings the database up to this version and stops (rehearsals on a copy)
 *
 * and the app's own:
 *
 * ```ts
 * await runCommand({ name: "shop", identity, open, commands: { "import-prices": () => import("./import-prices.js") } });
 * ```
 */
import type { createAudit } from "@hakeee/module-host/audit/server";
import type { Iam } from "@hakeee/module-host/iam/server";
import type { ServerHost } from "@hakeee/module-host/server";
import { orgsContract } from "@hakeee/module-orgs/contract";
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import type { AccountsIdentity } from "./accounts.js";
import type { AccountsConfig } from "./config.js";

/** The app as a command needs it: built, migrated, not listening. */
export interface OpenApp {
  app: { close(): Promise<unknown> };
  host: Pick<ServerHost, "client">;
  iam: Pick<Iam, "isRoot">;
  audit: Pick<ReturnType<typeof createAudit>, "record">;
}

export interface CommandsOptions {
  /** What people type before the command. */
  name: string;
  /** The settings, from the environment. */
  config(): AccountsConfig;
  identity(config: AccountsConfig): AccountsIdentity;
  /** The app without its timers and without mail: the server beside the command does that work. */
  open(identity: AccountsIdentity): Promise<OpenApp>;
  /** The app's own commands. Each reads `commandArgs()`. */
  commands?: Readonly<Record<string, () => Promise<unknown>>>;
}

/** The command's own arguments, whether it was started by its file or by name. */
export const commandArgs = (): string[] => process.argv.slice(2);

export const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

export async function accountNamed(identity: AccountsIdentity, email: string | undefined) {
  const wanted = email?.trim().toLowerCase();
  if (!wanted) return fail("Whose? Give their email address.");
  return (await identity.accounts.list()).find((a) => a.email.toLowerCase() === wanted) ?? fail(`No account with the email ${wanted}.`);
}

/** Runs the command named on the command line, then ends the process. */
export async function runCommand(options: CommandsOptions): Promise<void> {
  const commands: Record<string, () => Promise<unknown>> = {
    "create-root": () => createRoot(options),
    "reset-mfa": () => resetMfa(options),
    "reset-password": () => resetPassword(options),
    backup: () => backup(process.env.DATABASE_PATH?.trim() || "./data/app.db", commandArgs()[0] ?? fail("Usage: backup <file>")),
    migrate: () => migrate(options),
    ...options.commands,
  };
  const [name = ""] = process.argv.splice(2, 1);
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) return fail(`usage: ${options.name} <${Object.keys(commands).join(" | ")}> [...]`);
  await command();
  process.exit(0);
}

/**
 * The first account: a one-time link, like any invite, to choose the password and set up two-step login. Also makes the
 * company, org 1, with root as its first member.
 */
async function createRoot({ config: settings, identity: identityOf, open }: CommandsOptions) {
  const { values, positionals } = parseArgs({ args: commandArgs(), allowPositionals: true, options: { company: { type: "string" } } });
  const [email = "", ...rest] = positionals;
  const displayName = rest.join(" ").trim();
  const company = values.company?.trim() ?? "";
  if (!email.includes("@") || !displayName || !company) fail('Usage: create-root <email> <name> --company "<company>"');

  const config = settings();
  if (config.rootEmail && config.rootEmail.toLowerCase() !== email.toLowerCase()) fail(`IAM_ROOT_EMAIL is ${config.rootEmail}: root must be that account.`);
  const identity = identityOf(config);
  if ((await identity.accounts.list()).length) fail("There are accounts already, so root exists. Root invites everyone else on the Access page.");
  const created = await identity.accounts.invite({ email, displayName });
  if ("error" in created) throw new Error(created.error);

  const { app, host, iam, audit } = await open(identity);
  if (!iam.isRoot(created.id)) fail("The new account didn't become root; check IAM_ROOT_EMAIL.");
  const as = { userId: created.id, sessionId: "cli" };
  const orgs = host.client(orgsContract).commands;
  const org = await orgs.create(as, { slug: slugOf(company) || "company", name: company });
  await orgs.saveMember(as, { orgId: org.id, userId: created.id });
  audit.record({ action: "cli:create-root", outcome: "ok", targetUserId: created.id, detail: "server command line" });
  await app.close();
  console.log(`Created root ${displayName} <${email}> with the company ${org.name}\nOpen this within 7 days to choose a password:`);
  console.log(`  ${config.origins[0]}/invite/${created.token}`);
}

/** "Hodný pes s.r.o." → `hodny-pes-s-r-o`. */
export const slugOf = (name: string): string =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");

/**
 * The only way for root: admins reset others on the Access page, never root, so a stolen admin session can't strip root's
 * second factor. Their apps, passkeys and recovery codes stop working, they're logged out everywhere, and set up a new
 * factor at their next login.
 */
async function resetMfa({ config, identity: identityOf, open }: CommandsOptions) {
  const identity = identityOf(config());
  const account = await accountNamed(identity, commandArgs()[0]);
  const { app, audit } = await open(identity);
  await identity.accounts.resetMfa(account.id);
  audit.record({ action: "cli:reset-mfa", outcome: "ok", targetUserId: account.id, detail: "server command line" });
  await app.close();
  console.log(`Reset two-step login for ${account.displayName} <${account.email}>. They set up a new factor at their next login.`);
}

/**
 * For root, who has nobody above them on the Access page. Asks on the terminal, never as an argument. Their logins end, and
 * they choose their own at the next one; two-step login and the vault passphrase stay as they are.
 */
async function resetPassword({ config, identity: identityOf, open }: CommandsOptions) {
  const identity = identityOf(config());
  const account = await accountNamed(identity, commandArgs()[0]);
  const password = await askPassword(`New password for ${account.email}`);
  const { app, audit } = await open(identity);
  const result = await identity.accounts.resetPassword(account.id, password);
  if ("error" in result) fail(result.error === "weak-password" ? `Not that one: ${result.reason}.` : "That account has no password login.");
  await identity.accounts.revokeSessions(account.id);
  audit.record({ action: "cli:reset-password", outcome: "ok", targetUserId: account.id, detail: "server command line" });
  await app.close();
  console.log(`New password set for ${account.displayName} <${account.email}>; their logins ended.`);
}

/**
 * A consistent copy of the database while the server runs: SQLite's online backup, checked before it replaces the last one.
 * Encrypting it and moving it off the server is the caller's job (nix/module.nix, restic), and so are uploaded files.
 */
export async function backup(source: string, target: string): Promise<void> {
  process.umask(0o077);
  mkdirSync(dirname(target), { recursive: true });
  const partial = `${target}.partial`;
  rmSync(partial, { force: true });
  const db = new Database(source, { readonly: true, fileMustExist: true });
  await db.backup(partial);
  db.close();

  const copy = new Database(partial);
  // The copy inherits WAL mode; one self-contained file is what a backup should be.
  copy.pragma("journal_mode = DELETE");
  const check = copy.pragma("integrity_check", { simple: true });
  copy.close();
  if (check !== "ok") fail(`The copy failed its integrity check: ${String(check)}`);
  renameSync(partial, target);
  console.log(`Backed up ${source} to ${target}`);
}

/**
 * Needs none of the server's secrets, so a release can be rehearsed on a copy of the data. The server does the same by
 * itself as it starts.
 */
async function migrate({ name, identity, open }: CommandsOptions) {
  const databasePath = process.env.DATABASE_PATH?.trim() || fail("DATABASE_PATH must be set: the database to migrate");
  const filesDir = mkdtempSync(join(tmpdir(), `${name}-migrate-`));
  // Nobody logs in here: secrets of its own, thrown away with the process.
  const { app } = await open(
    identity({
      databasePath,
      filesDir,
      origins: ["https://localhost"],
      secure: true,
      sessionSecret: randomBytes(32).toString("hex"),
      mfaKey: randomBytes(32).toString("hex"),
      mfaRequired: true,
      signup: "closed",
      vaultIdleMs: 60_000,
    }),
  );
  await app.close();
  rmSync(filesDir, { recursive: true, force: true });
  console.log(`Migrated ${databasePath}`);
}

/** Twice, hidden on a terminal; from stdin's lines otherwise (scripts, tests). */
async function askPassword(label: string): Promise<string> {
  const tty = process.stdin.isTTY;
  let muted = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: tty });
  // One iterator for both answers: piped input arrives at once, and rl.question would drop the second line.
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (prompt: string) => {
    process.stdout.write(prompt);
    muted = true;
    const { value, done } = await lines.next();
    muted = false;
    if (tty) process.stdout.write("\n");
    return done ? fail("No password given.") : (value as string);
  };
  const first = await ask(`${label}: `);
  const second = await ask("Again: ");
  rl.close();
  return first === second ? first : fail("The passwords don't match.");
}
