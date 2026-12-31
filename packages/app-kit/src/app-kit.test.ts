/**
 * A small app on the kit, as README.md shows it: its first account made by `create-root`, the invite taken, a password link by
 * email, and what refuses to start.
 */
import { createAudit } from "@hakeee/module-host/audit/server";
import { createIam } from "@hakeee/module-host/iam/server";
import { hardenApp } from "@hakeee/module-host/kit";
import { createServerHost } from "@hakeee/module-host/server";
import { messagingContract } from "@hakeee/module-messaging/contract";
import { createMessagingServer, type OutgoingEmail } from "@hakeee/module-messaging/server";
import { orgsContract } from "@hakeee/module-orgs/contract";
import { createOrgsServer } from "@hakeee/module-orgs/server";
import { createProfileServer } from "@hakeee/module-profile/server";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import Fastify from "fastify";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { accountsIdentity, hasAccounts, type AccountsIdentity } from "./accounts.js";
import { runCommand, slugOf } from "./commands.js";
import { accountsConfig, backgroundWork, originsOf } from "./config.js";
import type { Identity } from "./identity.js";
import { localIdentity } from "./local.js";
import { ACCOUNT_TEMPLATES, createMail, mailTransport } from "./mail.js";

const ORIGIN = "https://shop.test";
const dir = mkdtempSync(join(tmpdir(), "app-kit-"));
const env = {
  NODE_ENV: "production",
  DATABASE_PATH: join(dir, "app.db"),
  SESSION_SECRET: "0123456789abcdef".repeat(4),
  MFA_KEY: "fedcba9876543210".repeat(4),
  IAM_ROOT_EMAIL: "root@example.com",
  WEB_ORIGIN: ORIGIN,
  TRUST_PROXY: "1",
  MAIL_FROM: "Shop <shop@example.com>",
};
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const sent: OutgoingEmail[] = [];
async function open(identity: Identity, mailed = false) {
  const { sqlite } = identity;
  const iam = createIam({ accounts: identity.accounts, rootEmail: identity.rootEmail });
  const audit = createAudit();
  const mail = createMail({
    env,
    origin: ORIGIN,
    timeZone: "UTC",
    host: () => host,
    account: (id) => {
      const u = sqlite.prepare("SELECT email, display_name AS name, disabled_at AS off FROM user WHERE id = ?").get(id) as
        { email: string; name: string; off: unknown } | undefined;
      return u && { email: u.email, name: u.name, disabled: !!u.off };
    },
    orgOf: () => 1,
  });
  const host = createServerHost({
    modules: [
      iam.module,
      audit.module,
      createOrgsServer(),
      createProfileServer({ languages: ["en", "cs"] }),
      createMessagingServer({
        templates: ACCOUNT_TEMPLATES,
        languages: ["en", "cs"],
        transport: mailed ? { send: async (email) => void sent.push(email) } : null,
        senderOf: () => ({ from: env.MAIL_FROM, vars: { business: "Shop" } }),
      }),
    ],
    db: drizzle(sqlite) as never,
    ...identity.host,
    authorize: (caller, action, resource) => mail.may(caller, action) || iam.authorize(caller, action, resource),
    sharedTables: ["user"],
    live: false,
  });
  host.migrate();
  const app = Fastify();
  hardenApp(app, { origins: [ORIGIN], secure: true });
  await identity.mount(app, { iam, audit, mail, canMail: mailed });
  await app.register(async (staff) => {
    identity.protect(staff);
    await staff.register(host.routes, { prefix: "/m" });
  });
  return { app, host, iam, audit };
}
const identity = (config = accountsConfig(env)) => accountsIdentity(config, { name: "Shop" });

/** Runs a command as the command line would; what it printed, and how it ended. */
async function command(...args: string[]) {
  const said: string[] = [];
  const argv = process.argv;
  process.argv = ["node", "cli.js", ...args];
  const say = (...line: unknown[]) => void said.push(line.join(" "));
  vi.spyOn(console, "log").mockImplementation(say);
  vi.spyOn(console, "error").mockImplementation(say);
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw Object.assign(new Error("exit"), { code });
  });
  const own = vi.fn(async () => undefined);
  try {
    await runCommand({ name: "shop", config: () => accountsConfig(env), identity: (c) => identity(c), open, commands: { own } });
    return { code: undefined, said, own };
  } catch (error) {
    if ((error as Error).message !== "exit") throw error;
    return { code: (error as { code?: number }).code, said, own };
  } finally {
    process.argv = argv;
  }
}
afterEach(() => vi.restoreAllMocks());

describe("the commands", () => {
  it("make root and its company once, copy the database, and know the app's own", async () => {
    expect(await command()).toMatchObject({ code: 1, said: [expect.stringMatching(/^usage: shop <create-root \| .* \| own>/)] });
    expect((await command("create-root", "someone@example.com", "Someone", "--company", "Shop")).said[0]).toContain("IAM_ROOT_EMAIL is root@example.com");
    const made = await command("create-root", "root@example.com", "Root", "Person", "--company", "Malý obchod s.r.o.");
    expect(made.code).toBe(0);
    expect(made.said[0]).toContain("Created root Root Person <root@example.com> with the company Malý obchod s.r.o.");
    expect(made.said[1]).toMatch(/https:\/\/shop\.test\/invite\/[\w-]+$/);
    expect((await command("create-root", "root@example.com", "Again", "--company", "Shop")).said[0]).toContain("accounts already");
    expect((await command("own")).own).toHaveBeenCalledOnce();

    vi.stubEnv("DATABASE_PATH", env.DATABASE_PATH);
    const copy = join(dir, "backups", "app.db");
    expect(await command("backup", copy)).toMatchObject({ code: 0 });
    vi.unstubAllEnvs();
    const db = new Database(copy, { readonly: true });
    expect(db.prepare("SELECT slug FROM orgs_org").all()).toEqual([{ slug: "maly-obchod-s-r-o" }]);
    db.close();
    expect(slugOf("  Žluťoučký & kůň ")).toBe("zlutoucky-kun");
  });
});

describe("the server", () => {
  it("lets nobody in without a login, and mails a password link once the invite is taken", async () => {
    const people = identity();
    const built = await open(people, true);
    const post = (url: string, payload: object, headers = {}) => built.app.inject({ method: "POST", url, payload, headers: { origin: ORIGIN, ...headers } });
    expect((await post("/m/orgs/rpc/mine", {})).statusCode).toBe(401);
    expect((await post("/m/orgs/rpc/mine", {}, { origin: "https://elsewhere.test" })).statusCode).toBe(403);

    const invited = await people.accounts.invite({ email: "ana@example.com", displayName: "Ana" });
    if ("error" in invited) throw new Error(invited.error);
    expect((await post(`/auth/invites/${invited.token}/accept`, { password: "correct horse battery staple" })).statusCode).toBe(200);
    expect((await post("/auth/password-reset/request", { email: "ana@example.com" })).statusCode).toBe(200);
    const email = await vi.waitFor(() => sent.find((e) => e.to === "ana@example.com") ?? Promise.reject(new Error("no email yet")));
    expect(email.text).toMatch(/https:\/\/shop\.test\/reset-password\/[\w-]+\?lang=en/);
    // The outbox never shows the link.
    const root = { userId: 1, sessionId: "test", orgId: 1 };
    const [kept] = await built.host.client(messagingContract).queries.messages(root, { ref: `user:${invited.id}` });
    expect(kept!.text).toContain("[hidden]");
    expect((await built.host.client(orgsContract).queries.mine(root, {})).length).toBe(1);
    await built.app.close();
  });
});

describe("open sign-up", () => {
  it("is off unless the settings or the app say so, and works in production then", async () => {
    expect(accountsConfig(env).signup).toBe("closed");
    expect(accountsConfig(env, { signup: "open" }).signup).toBe("open");
    expect(accountsConfig({ ...env, SIGNUP: "closed" }, { signup: "open" }).signup).toBe("closed");
    expect(() => accountsConfig({ ...env, SIGNUP: "yes" })).toThrow(/SIGNUP/);

    const people = identity(accountsConfig({ ...env, DATABASE_PATH: join(dir, "open.db"), SIGNUP: "open" }));
    expect(hasAccounts(people)).toBe(false);
    vi.stubEnv("NODE_ENV", "production");
    const { app } = await open(people);
    const payload = { email: "new@example.com", password: "correct horse battery staple", create: true, name: "New" };
    const made = await app.inject({ method: "POST", url: "/auth/login", headers: { origin: ORIGIN }, payload });
    expect(made.statusCode, made.body).toBe(200);
    expect(hasAccounts(people)).toBe(true);
    await app.close();
    vi.unstubAllEnvs();
  });
});

describe("optional two-step login", () => {
  it("is what the app says, refused in production only where the app requires it", async () => {
    expect(accountsConfig(env).mfaRequired).toBe(true);
    expect(accountsConfig(env, { mfa: "optional" }).mfaRequired).toBe(false);
    expect(accountsConfig({ ...env, MFA_REQUIRED: "all" }, { mfa: "optional" }).mfaRequired).toBe(true);
    expect(accountsConfig({ ...env, MFA_REQUIRED: "off" }, { mfa: "optional" }).mfaRequired).toBe(false);
    expect(() => accountsConfig({ ...env, MFA_REQUIRED: "off" })).toThrow(/MFA_REQUIRED must be all/);
    expect(() => accountsConfig({ ...env, MFA_REQUIRED: "none" }, { mfa: "optional" })).toThrow(/MFA_REQUIRED must be all or off/);
    expect(accountsConfig({ ...env, NODE_ENV: "development", MFA_REQUIRED: "off" }).mfaRequired).toBe(false);

    const people = identity(accountsConfig({ ...env, DATABASE_PATH: join(dir, "optional.db"), SIGNUP: "open" }, { mfa: "optional" }));
    vi.stubEnv("NODE_ENV", "production");
    const { app } = await open(people);
    const payload = { email: "own@example.com", password: "correct horse battery staple", create: true, name: "Own" };
    const made = await app.inject({ method: "POST", url: "/auth/login", headers: { origin: ORIGIN }, payload });
    expect(made.json(), made.body).toEqual({ status: "logged_in" });
    await app.close();
    vi.unstubAllEnvs();
  });
});

describe("the settings", () => {
  it("refuse an unsafe production, and find the web app in development", () => {
    expect(() => accountsConfig({ ...env, MFA_KEY: "" })).toThrow(/MFA_KEY/);
    expect(() => accountsConfig({ ...env, DATABASE_PATH: "" })).toThrow(/DATABASE_PATH/);
    expect(() => accountsConfig({ ...env, WEB_ORIGIN: "http://shop.test" })).toThrow(/https/);
    expect(originsOf({}, 5180)).toEqual(["http://localhost:5180"]);
    expect(originsOf({ DEVHOST_URL: "https://shop.dev.test" })).toEqual(["https://shop.dev.test"]);
    expect(backgroundWork({ BACKGROUND_WORK: "off" })).toBe(false);
    expect(mailTransport({})).toBeNull();
  });
});

describe("without a login", () => {
  const local = (file: string) => ({ ...env, NODE_ENV: "development", DATABASE_PATH: join(dir, file) });
  const start = (e: NodeJS.ProcessEnv) => localIdentity(accountsConfig(e), { name: "Shop", env: e });

  it("lets the one person in as root, the same one next time", async () => {
    const e = local("local.db");
    for (let run = 0; run < 2; run++) {
      const id = start(e);
      const { app } = await open(id);
      expect((await app.inject({ url: "/auth/status" })).json()).toMatchObject({ authenticated: true });
      const orgs = await app.inject({ method: "POST", url: "/m/orgs/rpc/mine", headers: { origin: ORIGIN }, payload: {} });
      expect(orgs.statusCode, orgs.body).toBe(200);
      // Another site open in the same browser doesn't get to act as them.
      expect((await app.inject({ method: "POST", url: "/m/orgs/rpc/mine", headers: { origin: "https://evil.test" }, payload: {} })).statusCode).toBe(403);
      expect(id.sqlite.prepare("SELECT count(*) AS n FROM user").get()).toEqual({ n: 1 });
      await app.close();
      id.sqlite.close();
    }
  });
  it("refuses production, and a database with real accounts", () => {
    expect(() => localIdentity(accountsConfig(env), { name: "Shop", env })).toThrow("development only");
    const e = local("real.db");
    const id = start(e);
    id.sqlite.prepare("UPDATE user SET email = 'someone@example.com'").run();
    id.sqlite.close();
    expect(() => start(e)).toThrow("real accounts");
  });
});
