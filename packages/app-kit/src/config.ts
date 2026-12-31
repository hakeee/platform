/**
 * The settings of an install with real accounts, from the environment:
 *
 *   DATABASE_PATH     the SQLite file (default ./data/app.db); uploads go in FILES_DIR (default: files/ beside it)
 *   SESSION_SECRET    32 bytes as hex (openssl rand -hex 32): encrypts the login cookie
 *   MFA_KEY           32 bytes as hex, another one: encrypts authenticator secrets. Losing it: everyone sets two-step up again
 *   IAM_ROOT_EMAIL    the root account; made with `create-root`
 *   WEB_ORIGIN        the https address people open; TRUST_PROXY=1 behind one proxy
 *   SIGNUP            closed (default; everyone is invited) or open (anyone who reaches the address makes their own account)
 *   MFA_REQUIRED      all (everyone sets up a second step at login) or off (only those who chose one on their Security page are
 *                     asked for it). The app's `mfa` is the default: all for "required", off for "optional". In production off
 *                     only where the app says "optional"
 *   BACKGROUND_WORK   off: this process leaves what runs on a timer (sending email, jobs, reminders) to another one on the same
 *                     database. A pilot release runs beside the normal one that way: two would send everything twice
 *   SMTP_*, MAIL_*    email: `./mail`
 *
 * In production (NODE_ENV=production) a missing or unsafe one stops the start. In development the two secrets are
 * made once and kept beside the database.
 */
import * as kit from "@hakeee/module-host/kit";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface AccountsConfig {
  databasePath: string;
  filesDir: string;
  origins: string[];
  secure: boolean;
  sessionSecret: string;
  mfaKey: string;
  mfaRequired: boolean;
  rootEmail?: string;
  signup: "open" | "closed";
  vaultIdleMs: number;
}

/** The web app's addresses, the first for links; in development devhost's, else the local web server's. */
export const originsOf = (env: NodeJS.ProcessEnv, webPort = 5173) =>
  kit.webOrigins(env, [env.DEVHOST_URL ?? `http://localhost:${env.WEB_PORT ?? env.PORT ?? webPort}`]);

export const ROOT_HINT = "create it with create-root";

export const backgroundWork = (env: NodeJS.ProcessEnv): boolean => env.BACKGROUND_WORK?.trim() !== "off";

/**
 * `webPort`: where the app's web server is in development without devhost. `signup`: the app's own default, when SIGNUP isn't set.
 * `mfa`: whether two-step login is for everyone ("required", the default) or each person's choice ("optional", in production too);
 * MFA_REQUIRED overrides it, though an app that requires it can only be made optional outside production.
 */
export function accountsConfig(
  env: NodeJS.ProcessEnv = process.env,
  { webPort, signup = "closed", mfa = "required" }: { webPort?: number; signup?: AccountsConfig["signup"]; mfa?: "required" | "optional" } = {},
): AccountsConfig {
  const asked = env.SIGNUP?.trim() || signup;
  if (asked !== "open" && asked !== "closed") throw new Error(`SIGNUP must be open or closed, not "${asked}"`);
  const mfaRequired = env.MFA_REQUIRED?.trim() || (mfa === "optional" ? "off" : "all");
  if (mfaRequired !== "all" && mfaRequired !== "off") throw new Error(`MFA_REQUIRED must be all or off, not "${mfaRequired}"`);
  if (kit.isProduction(env)) {
    kit.mustPassProductionProblems(env, {
      rootHint: ROOT_HINT,
      mfaOptional: mfa === "optional",
      extra: (e) => [
        ...(e.DATABASE_PATH?.trim() ? [] : ["DATABASE_PATH must be set: where the database is kept"]),
        // The server kit also knows OIDC, which `./accounts` hasn't wired yet.
        ...((e.AUTH_MODE ?? "single") === "single" ? [] : ["AUTH_MODE must be single: the only login here so far"]),
      ],
    });
  }
  const databasePath = resolve(env.DATABASE_PATH?.trim() || "./data/app.db");
  const dir = dirname(databasePath);
  mkdirSync(dir, { recursive: true });
  const secrets = kit.isProduction(env) ? { SESSION_SECRET: "", MFA_KEY: "" } : devSecrets(join(dir, "dev-secrets.json"));
  const origins = originsOf(env, webPort);
  return {
    databasePath,
    filesDir: resolve(env.FILES_DIR?.trim() || join(dir, "files")),
    origins,
    secure: kit.cookieSecure(env, origins),
    sessionSecret: env.SESSION_SECRET?.trim() || secrets.SESSION_SECRET,
    mfaKey: env.MFA_KEY?.trim() || secrets.MFA_KEY,
    mfaRequired: mfaRequired === "all",
    rootEmail: env.IAM_ROOT_EMAIL?.trim() || undefined,
    signup: asked,
    vaultIdleMs: Number(env.VAULT_IDLE_TIMEOUT_SECONDS ?? 1800) * 1000,
  };
}

function devSecrets(file: string): { SESSION_SECRET: string; MFA_KEY: string } {
  if (!existsSync(file)) {
    const made = { SESSION_SECRET: randomBytes(32).toString("hex"), MFA_KEY: randomBytes(32).toString("hex") };
    writeFileSync(file, JSON.stringify(made, null, 2), { mode: 0o600 });
  }
  return JSON.parse(readFileSync(file, "utf8")) as { SESSION_SECRET: string; MFA_KEY: string };
}
