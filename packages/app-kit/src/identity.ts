/**
 * Who is calling, and where the data lives. An app's server only knows this interface, so the same app runs with
 *
 *   accounts   real accounts (vault-service login, two-step) on a database file: `./accounts`
 *   local      no login, one person on their own machine, for development: `./local`
 *   a demo     made-up people picked in a switcher without a login, in memory: the app's own, never in production
 */
import type { createAudit } from "@hakeee/module-host/audit/server";
import type { Iam, IamAccounts } from "@hakeee/module-host/iam/server";
import type { Caller, ServerHostOptions } from "@hakeee/module-host/server";
import type Database from "better-sqlite3";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppMail } from "./mail.js";

export interface Identity {
  kind: "accounts" | "local" | "demo";
  sqlite: Database.Database;
  /** The accounts, for IAM: who there is, and (with real ones) inviting and disabling them. */
  accounts: IamAccounts;
  rootEmail?: string;
  /** What the login keeps about someone, for their own export: never secrets. */
  accountData?(userId: number): unknown;
  /** Removes someone's login, name, email and vault for good (a disabled account). */
  eraseAccount(userId: number, displayName: string): Promise<void>;
  /** Uploaded files. */
  filesDir: string;
  /** The gates and the vault, as module-host takes them. */
  host: Pick<ServerHostOptions, "requireVault" | "vaultFor" | "vaultEvents" | "activeCallers" | "extraActions"> & {
    requireCaller(request: FastifyRequest, reply: FastifyReply): Caller | undefined;
  };
  /** The session that work done for nobody in particular runs under (a public page, as root). */
  systemSession(userId: number): string;
  /** The login's own routes, before the modules' ones. `canMail`: a mail server is set up, so links can be sent. */
  mount(app: FastifyInstance, parts: { iam: Iam; audit: ReturnType<typeof createAudit>; mail: AppMail; canMail: boolean }): Promise<void>;
  /** Added to every route that needs a login. */
  protect(scope: FastifyInstance): void;
}

export function cookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key !== name) continue;
    try {
      return decodeURIComponent(value.join("="));
    } catch {
      return undefined;
    }
  }
  return undefined;
}
