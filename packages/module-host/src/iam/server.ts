import { fileURLToPath } from "node:url";
import { OperationError, type ActionKind, type ResourceCheck } from "../contract.js";
import type { Caller, CallerAuthFacts } from "../client.js";
import { defineServerModule } from "../server/index.js";
import { iamContract } from "./contract.js";
import {
  MANAGED_POLICIES,
  STARTER_ROLES,
  evaluate,
  isDenied,
  statementProblems,
  type ActionMeta,
  type PolicyDocument,
  type PolicyStatement,
} from "./policy.js";
import { iamOrgRole, iamPolicy, iamRole, iamRolePolicy, iamRoot, iamUserRole } from "./schema.js";

export interface IamAccount {
  id: number;
  email: string;
  displayName: string;
  /** A machine account (token login only). Default false. */
  service?: boolean;
  disabled?: boolean;
  /** Has a way to log in. Default true. */
  login?: boolean;
  /** Has a second factor; leave out where not tracked. */
  mfa?: boolean;
  invite?: { state: "pending" | "expired" | "accepted" | "revoked"; expiresAt: string } | null;
}

type InviteResult = { token: string; expiresAt: Date } | { error: "not-found" | "accepted" | "erased" } | { error: "idp"; message: string };

/**
 * Where accounts live - IAM only attaches roles to them. With vault-service:
 * `createAccountStore(db)`. Leave out `create` where accounts come from
 * elsewhere (OIDC): the admin UI then can't create them.
 */
export interface IamAccounts {
  list(): IamAccount[] | Promise<IamAccount[]>;
  create?(input: {
    email: string;
    password: string;
    displayName: string;
  }): Promise<{ id: number } | { error: "email-taken" } | { error: "weak-password"; reason: string }>;
  disable?(userId: number): Promise<void>;
  enable?(userId: number): Promise<{ ok: true } | { error: "not-found" | "erased" }>;
  revokeSessions?(userId: number): Promise<void>;
  resetPassword?(userId: number, password: string): Promise<{ ok: true } | { error: "no-local-login" } | { error: "weak-password"; reason: string }>;
  /** An account with no login yet, plus a one-time invite token (vault-service's `accounts.invite`). */
  invite?(input: {
    email: string;
    displayName: string;
  }): Promise<{ id: number; token: string; expiresAt: Date } | { error: "email-taken" } | { error: "idp"; message: string }>;
  /** A fresh token for an invite not yet accepted; earlier ones stop working. */
  reinvite?(userId: number): Promise<InviteResult>;
  revokeInvite?(userId: number): Promise<void>;
  /** Removes every second factor; they set one up again at their next login. */
  resetMfa?(userId: number): Promise<void>;
  /**
   * OIDC: replaces the person's roles at the IdP (vault-service's
   * `accounts.setIdpRoles`). With it and `oidc`, roles picked here are
   * granted there, so the IdP stays where roles live.
   */
  setIdpRoles?(userId: number, roles: readonly string[]): Promise<{ ok: true } | { error: "no-idp" } | { error: "idp"; message: string }>;
  /** A machine account with no password and no vault (vault-service's `accounts.create({ service: true })`). */
  createService?(input: { email: string; displayName: string }): Promise<{ id: number } | { error: "email-taken" }>;
  /** API tokens for an account (vault-service's `createApiTokenStore`), for `createServiceUser`/`revokeApiToken`. */
  apiTokens?: {
    create(
      userId: number,
      input: { name: string; expiresDays?: number },
    ): { id: number; token: string; expiresAt: Date | null } | Promise<{ id: number; token: string; expiresAt: Date | null }>;
    revoke(id: number, userId: number): boolean | Promise<boolean>;
  };
}

/** What `invites.send` gets: everything for the email, including the one-time link. */
export interface IamInviteMail {
  userId: number;
  email: string;
  displayName: string;
  link: string;
  expiresAt: string;
  /** A resend rather than the first invite. */
  again: boolean;
}

/** What vault-service's `onLogin` hands over (see `createAuthRoutes`). */
export interface IamLoginEvent {
  userId: number;
  /** This login created the account (open signup, first OIDC login). */
  created: boolean;
  provider: string;
  /** The IdP's ID token claims, for OIDC logins. */
  claims?: Record<string, unknown>;
}

export interface IamOptions {
  accounts: IamAccounts;
  /** The root account. Default: the first account (lowest id), fixed the first time IAM sees one. */
  rootEmail?: string;
  /** Roles given to accounts created by signing up (not by an admin, who picks roles). */
  defaultRoles?: readonly string[];
  /**
   * The app's own managed policies, next to AdministratorAccess and
   * ReadOnlyAccess: kept matching this code on every boot, and not
   * editable or deletable in the UI. Names can't reuse a built-in one.
   */
  policies?: Readonly<Record<string, { description: string; document: PolicyDocument }>>;
  /**
   * Roles created on a fresh install, instead of the built-in `admin` and
   * `member`. Ordinary data afterwards, like those. Their policies must be
   * managed ones (built-in or `policies`).
   */
  starterRoles?: Readonly<Record<string, { description: string; policies: readonly string[] }>>;
  /**
   * OIDC: IdP role -> IAM role, applied at every login (replacing the
   * previous login's). `rolesFromClaims` reads the IdP roles; the default
   * understands Zitadel's `urn:zitadel:iam:org:project[:<id>]:roles` claim.
   */
  oidc?: { roleMap: Readonly<Record<string, string>>; rolesFromClaims?: (claims: Record<string, unknown>) => string[] };
  /**
   * Inviting needs `accounts.invite` and these. `link` turns a token into the
   * page the person opens (build it from configuration, never a request).
   * `send` emails it, as the admin who invited; without it, or when it
   * throws, the admin is shown the link to pass on.
   */
  invites?: { link(token: string): string; send?(call: Caller, mail: IamInviteMail): Promise<void> };
  logError?: (error: unknown, message: string) => void;
  /**
   * Org memberships for `iam:people`'s `iam:orgs` attribute (which
   * `PeopleInMyOrg` tests), on top of the orgs where people have IAM org
   * roles: e.g. from the orgs module, where membership lives. User id -> org ids.
   */
  people?: { orgsOf(userIds: readonly number[]): ReadonlyMap<number, readonly number[]> | Promise<ReadonlyMap<number, readonly number[]>> };
  /**
   * How long a user's resolved policy statements are cached, in ms. Local
   * changes (this process's commands) always clear the cache immediately, so
   * this only bounds how long another process's role/policy edits take to
   * land here. Default 30_000; 0 disables the cache (every check re-reads).
   */
  statementsCacheMs?: number;
}

interface Raw {
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
  transaction<T>(fn: () => T): () => T;
}

const ALWAYS_ALLOWED = new Set(["iam:myAccess", "iam:people"]);

/** Zitadel puts project roles in `urn:zitadel:iam:org:project[:<projectId>]:roles` as `{ role: {...orgs} }`. */
export function zitadelRoles(claims: Record<string, unknown>): string[] {
  const roles = new Set<string>();
  for (const [key, value] of Object.entries(claims)) {
    if (/^urn:zitadel:iam:org:project(:\d+)?:roles$/.test(key) && value && typeof value === "object") {
      for (const role of Object.keys(value)) roles.add(role);
    }
  }
  return [...roles];
}

/**
 * The built-in IAM module. Install `module` in the host, pass `authorize`
 * as the host's `authorize`, and `onLogin` to vault-service's
 * `createAuthRoutes` (for OIDC role mapping and signup default roles).
 *
 * Users get roles, roles get policies, policies allow or deny actions -
 * see ./policy.ts. Root is allowed everything.
 */
/** A stand-in name from an email ("jan.novak@x.cz" -> "jan.novak"), for accounts made without one. */
export const nameFromEmail = (email: string) => email.split("@")[0]!.trim() || "New user";

export function createIam(options: IamOptions) {
  for (const name of Object.keys(options.policies ?? {})) {
    if (name in MANAGED_POLICIES) throw new Error(`IAM: policy "${name}" is built in and can't be redefined`);
  }
  const managedPolicies = { ...MANAGED_POLICIES, ...options.policies };
  const starterRoles = options.starterRoles ?? STARTER_ROLES;
  for (const [role, { policies }] of Object.entries(starterRoles)) {
    for (const policy of policies) {
      if (!(policy in managedPolicies)) throw new Error(`IAM: starter role "${role}" uses "${policy}", which isn't a managed policy`);
    }
  }
  let raw: Raw | undefined;
  let actionInfo: Map<string, ActionMeta> | undefined;
  let listActions: () => readonly { action: string; kind: ActionKind; resource?: string }[] = () => [];
  let seeded = false;
  let rootId: number | undefined;
  const statementsCacheMs = options.statementsCacheMs ?? 30_000;
  const statementsByUser = new Map<string, { statements: PolicyStatement[]; expiresAt: number }>();

  const db = () => {
    if (!raw) throw new Error("IAM: the module isn't installed in a server host");
    return raw;
  };
  const infoOf = (action: string) => (actionInfo ??= new Map(listActions().map((a) => [a.action, { kind: a.kind, resource: a.resource }]))).get(action);
  const changed = () => statementsByUser.clear();

  /** Managed policies always match this code; starter roles only appear on a fresh install. */
  const seed = () => {
    if (seeded) return;
    const sql = db();
    sql.transaction(() => {
      const fresh = !sql.prepare("SELECT 1 FROM iam_root").get() && !sql.prepare("SELECT 1 FROM iam_role").get();
      for (const [name, policy] of Object.entries(managedPolicies)) {
        sql
          .prepare(
            `INSERT INTO iam_policy (name, description, document, managed) VALUES (?, ?, ?, 1)
             ON CONFLICT (name) DO UPDATE SET description = excluded.description, document = excluded.document, managed = 1`,
          )
          .run(name, policy.description, JSON.stringify(policy.document));
      }
      if (fresh) {
        for (const [name, role] of Object.entries(starterRoles)) {
          sql.prepare("INSERT INTO iam_role (name, description) VALUES (?, ?)").run(name, role.description);
          for (const policy of role.policies) sql.prepare("INSERT INTO iam_role_policy (role, policy) VALUES (?, ?)").run(name, policy);
        }
      }
    })();
    seeded = true;
  };

  const root = (): number | undefined => {
    if (rootId !== undefined) return rootId;
    const sql = db();
    const row = sql.prepare("SELECT user_id AS id FROM iam_root").get() as { id: number } | undefined;
    if (row) return (rootId = row.id);
    const candidate = (
      options.rootEmail
        ? sql.prepare("SELECT id FROM user WHERE lower(email) = lower(?)").get(options.rootEmail)
        : sql.prepare("SELECT id FROM user ORDER BY id LIMIT 1").get()
    ) as { id: number } | undefined;
    if (!candidate) return undefined;
    sql.prepare("INSERT OR IGNORE INTO iam_root (user_id) VALUES (?)").run(candidate.id);
    return (rootId = candidate.id);
  };

  /** The user's roles everywhere, plus their roles in `orgId` when the call acts in one. */
  const statementsFor = (userId: number, orgId?: number): PolicyStatement[] => {
    const key = `${userId}:${orgId ?? ""}`;
    const cached = statementsByUser.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.statements;
    if (cached) statementsByUser.delete(key);
    const now = Date.now();
    const rows = db()
      .prepare(
        `SELECT DISTINCT p.name, p.document FROM (
             SELECT role FROM iam_user_role WHERE user_id = ? AND (until IS NULL OR until > ?)
             UNION SELECT role FROM iam_org_role WHERE user_id = ? AND org_id = ? AND (until IS NULL OR until > ?)
           ) r
           JOIN iam_role_policy rp ON rp.role = r.role
           JOIN iam_policy p ON p.name = rp.policy`,
      )
      .all(userId, now, userId, orgId ?? null, now) as { document: string }[];
    const statements = rows.flatMap((r) => (JSON.parse(r.document) as PolicyDocument).statements);
    if (statementsCacheMs > 0) statementsByUser.set(key, { statements, expiresAt: Date.now() + statementsCacheMs });
    return statements;
  };

  const selfServiceActions = () =>
    listActions()
      .filter((a) => a.kind === "self-service")
      .map((a) => a.action);
  const allowedFor = (userId: number, action: string, resource?: ResourceCheck, orgId?: number, auth?: CallerAuthFacts): boolean => {
    // Always allowed to run; record checks (iam:people's people) still go through policies.
    if (ALWAYS_ALLOWED.has(action) && resource === undefined) return true;
    seed();
    if (userId === root()) return true;
    const request = { userId, orgId, resource, auth };
    const statements = statementsFor(userId, orgId);
    if (infoOf(action)?.kind === "self-service") return !isDenied(statements, action, infoOf, request);
    return evaluate(statements, action, infoOf, request);
  };
  /** Admin actions on someone else's account: never root, and (for disabling) not yourself. */
  const assertTarget = (callerId: number, userId: number, what: string, notSelf = false) => {
    if (userId === root()) throw new OperationError(400, `root can't be ${what}`);
    if (notSelf && userId === callerId) throw new OperationError(400, `you can't ${what.replace(/d$/, "")} yourself`);
  };
  const need = <K extends "disable" | "enable" | "revokeSessions" | "resetPassword" | "reinvite" | "revokeInvite" | "resetMfa">(key: K) => {
    const fn = options.accounts[key];
    if (!fn) throw new OperationError(400, "not supported for these accounts");
    return fn.bind(options.accounts) as NonNullable<IamAccounts[K]>;
  };

  const canInvite = () => options.accounts.invite !== undefined && options.invites !== undefined;
  const logError = options.logError ?? ((error, message) => console.error(message, error));
  /** Emails the link when the app can; otherwise hands it to the admin. */
  const deliver = async (call: Caller, account: { userId: number; email: string; displayName: string }, token: string, expiresAt: Date, again: boolean) => {
    const link = options.invites!.link(token);
    const mail = { ...account, link, expiresAt: expiresAt.toISOString(), again };
    if (options.invites!.send) {
      try {
        await options.invites!.send(call, mail);
        return { link: null, expiresAt: mail.expiresAt, emailed: true };
      } catch (error) {
        logError(error, "iam: sending an invite failed");
      }
    }
    return { link, expiresAt: mail.expiresAt, emailed: false };
  };

  /**
   * Roles live at the IdP: what an admin picks here is granted there (the IdP
   * roles mapped to these IAM roles) and recorded as the IdP's, which the next
   * login confirms. Changing it at the IdP still changes it here.
   */
  const rolesAtIdp = () => options.oidc !== undefined && options.accounts.setIdpRoles !== undefined;
  /** IAM roles -> the IdP roles that map to them (the first, when several do). */
  const toIdpRoles = (roles: readonly string[]) => {
    const entries = Object.entries(options.oidc!.roleMap);
    const missing = roles.filter((role) => !entries.some(([, mapped]) => mapped === role));
    if (missing.length > 0) throw new OperationError(400, `not in the OIDC role map, so the identity provider can't grant it: ${missing.join(", ")}`);
    return [...new Set(roles.map((role) => entries.find(([, mapped]) => mapped === role)![0]))];
  };
  /** Grants the roles at the IdP. False when the account has no login there (its roles then stay manual). */
  const pushRoles = async (userId: number, roles: readonly string[]): Promise<boolean> => {
    const result = await options.accounts.setIdpRoles!(userId, toIdpRoles(roles));
    if ("error" in result) {
      if (result.error === "no-idp") return false;
      throw new OperationError(502, `the identity provider refused the roles: ${result.message}`);
    }
    const sql = db();
    sql.transaction(() => {
      sql.prepare("DELETE FROM iam_user_role WHERE user_id = ?").run(userId);
      for (const role of new Set(roles)) sql.prepare("INSERT INTO iam_user_role (user_id, role, source) VALUES (?, ?, 'oidc')").run(userId, role);
    })();
    changed();
    return true;
  };

  const roleNames = () => new Set((db().prepare("SELECT name FROM iam_role").all() as { name: string }[]).map((r) => r.name));
  const assertRolesExist = (roles: readonly string[]) => {
    const known = roleNames();
    const unknown = roles.filter((r) => !known.has(r));
    if (unknown.length > 0) throw new OperationError(400, `unknown role: ${unknown.join(", ")}`);
  };
  /** Parses a contract `until` (ISO). Undefined = no expiry; a past moment is a caller error, not a silent no-op grant. */
  const parseUntil = (until: string | undefined): number | null => {
    if (until === undefined) return null;
    const at = Date.parse(until);
    if (!Number.isFinite(at)) throw new OperationError(400, "until isn't a valid timestamp");
    if (at <= Date.now()) throw new OperationError(400, "until must be in the future");
    return at;
  };

  const replaceRoles = (userId: number, source: "manual" | "oidc", roles: readonly string[], until: number | null = null) => {
    const sql = db();
    sql.transaction(() => {
      sql.prepare("DELETE FROM iam_user_role WHERE user_id = ? AND source = ?").run(userId, source);
      for (const role of new Set(roles))
        sql.prepare("INSERT INTO iam_user_role (user_id, role, source, until) VALUES (?, ?, ?, ?)").run(userId, role, source, until);
    })();
    changed();
  };

  const module = defineServerModule({
    contract: iamContract,
    schema: { iamPolicy, iamRole, iamRolePolicy, iamUserRole, iamOrgRole, iamRoot },
    // Roles and policies are defined once for the install; iam_org_role carries its org itself.
    globalTables: ["iam_policy", "iam_role", "iam_role_policy", "iam_user_role", "iam_root"],
    migrationsFolder: fileURLToPath(new URL("../../migrations/iam", import.meta.url)),
    implement: (ctx) => {
      // Raw SQL rather than ctx.db's query builder: the app's drizzle copy and
      // ours may differ (linked repos), and these queries are simple.
      raw = (ctx.db as unknown as { $client: Raw }).$client;
      listActions = ctx.actions;
      // GDPR: a person's roles are data about them. Root is the install's owner and is never erased.
      ctx.privacy.handle("user", {
        export: (_call, userId) => ({
          root: userId === root(),
          roles: (
            db().prepare("SELECT role, source, until FROM iam_user_role WHERE user_id = ? ORDER BY role").all(userId) as {
              role: string;
              source: string;
              until: number | null;
            }[]
          ).map((r) => ({ role: r.role, source: r.source, until: r.until === null ? null : new Date(r.until).toISOString() })),
          orgRoles: (
            db().prepare("SELECT org_id AS orgId, role, until FROM iam_org_role WHERE user_id = ? ORDER BY org_id, role").all(userId) as {
              orgId: number;
              role: string;
              until: number | null;
            }[]
          ).map((r) => ({ orgId: r.orgId, role: r.role, until: r.until === null ? null : new Date(r.until).toISOString() })),
        }),
        erase: (_call, userId) => {
          if (userId === root()) throw new OperationError(400, "root can't be erased");
          const removed =
            (db().prepare("DELETE FROM iam_user_role WHERE user_id = ?").run(userId) as { changes: number }).changes +
            (db().prepare("DELETE FROM iam_org_role WHERE user_id = ?").run(userId) as { changes: number }).changes;
          changed();
          return { removed };
        },
      });
      return {
        queries: {
          myAccess: (call) => {
            seed();
            return {
              userId: call.userId,
              root: call.userId === root(),
              statements: statementsFor(call.userId, call.orgId),
              selfService: selfServiceActions().map((action) => ({ action, allowed: allowedFor(call.userId, action, undefined, call.orgId, call.auth) })),
              ...(call.auth ? { auth: call.auth } : {}),
            };
          },
          people: async (call, { ids }) => {
            seed();
            const all = await options.accounts.list();
            const wanted = ids === undefined ? all.filter((a) => !a.disabled) : all.filter((a) => ids.includes(a.id));
            if (!wanted.length) return [];
            const userIds = wanted.map((a) => a.id);
            const marks = userIds.map(() => "?").join(",");
            const orgs = new Map<number, Set<number>>();
            const roles = new Map<number, string[]>();
            for (const r of db()
              .prepare(`SELECT user_id AS userId, org_id AS orgId FROM iam_org_role WHERE user_id IN (${marks})`)
              .all(...userIds) as { userId: number; orgId: number }[]) {
              orgs.set(r.userId, (orgs.get(r.userId) ?? new Set()).add(r.orgId));
            }
            for (const [userId, extra] of (await options.people?.orgsOf(userIds)) ?? []) {
              for (const orgId of extra) orgs.set(userId, (orgs.get(userId) ?? new Set()).add(orgId));
            }
            for (const r of db()
              .prepare(`SELECT user_id AS userId, role FROM iam_user_role WHERE user_id IN (${marks}) AND (until IS NULL OR until > ?)`)
              .all(...userIds, Date.now()) as { userId: number; role: string }[]) {
              roles.set(r.userId, [...(roles.get(r.userId) ?? []), r.role]);
            }
            const visible = wanted.filter(
              (a) =>
                a.id === call.userId ||
                allowedFor(
                  call.userId,
                  "iam:people",
                  iamContract.resources.person.of(a.id, { orgs: [...(orgs.get(a.id) ?? [])], roles: roles.get(a.id) ?? [] }),
                  call.orgId,
                  call.auth,
                ),
            );
            return visible.map((a) => ({ id: a.id, name: a.displayName }));
          },
          users: async () => {
            seed();
            const rootUser = root();
            const rows = db().prepare("SELECT user_id AS userId, role, source, until FROM iam_user_role ORDER BY role").all() as {
              userId: number;
              role: string;
              source: "manual" | "oidc";
              until: number | null;
            }[];
            const accounts = await options.accounts.list();
            return accounts.map((a) => ({
              id: a.id,
              email: a.email,
              displayName: a.displayName,
              service: a.service ?? false,
              disabled: a.disabled ?? false,
              login: a.login ?? true,
              mfa: a.mfa ?? null,
              invite: a.invite ?? null,
              root: a.id === rootUser,
              roles: rows
                .filter((r) => r.userId === a.id)
                .map((r) => ({ name: r.role, source: r.source, until: r.until === null ? null : new Date(r.until).toISOString() })),
            }));
          },
          orgRoles: (_call, { orgId }) => {
            const rows = db().prepare("SELECT user_id AS userId, role, until FROM iam_org_role WHERE org_id = ? ORDER BY user_id, role").all(orgId) as {
              userId: number;
              role: string;
              until: number | null;
            }[];
            const byUser = new Map<number, { name: string; until: string | null }[]>();
            for (const r of rows)
              byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), { name: r.role, until: r.until === null ? null : new Date(r.until).toISOString() }]);
            return [...byUser].map(([userId, roles]) => ({ userId, roles }));
          },
          roles: () => {
            seed();
            const links = db().prepare("SELECT role, policy FROM iam_role_policy ORDER BY policy").all() as { role: string; policy: string }[];
            return (db().prepare("SELECT name, description FROM iam_role ORDER BY name").all() as { name: string; description: string }[]).map((r) => ({
              ...r,
              policies: links.filter((l) => l.role === r.name).map((l) => l.policy),
            }));
          },
          policies: () => {
            seed();
            return (
              db().prepare("SELECT name, description, document, managed FROM iam_policy ORDER BY managed DESC, name").all() as {
                name: string;
                description: string;
                document: string;
                managed: number;
              }[]
            ).map((p) => ({ name: p.name, description: p.description, managed: p.managed === 1, document: JSON.parse(p.document) }));
          },
          actions: () => [...ctx.actions()].sort((a, b) => a.action.localeCompare(b.action)),
          resources: () => [...ctx.resources()].map((r) => ({ ...r, attributes: [...r.attributes] })).sort((a, b) => a.type.localeCompare(b.type)),
          settings: () => ({
            canCreateUsers: options.accounts.create !== undefined,
            canDisableUsers: options.accounts.disable !== undefined && options.accounts.enable !== undefined,
            canResetPasswords: options.accounts.resetPassword !== undefined,
            canRevokeSessions: options.accounts.revokeSessions !== undefined,
            canInvite: canInvite(),
            emailsInvites: canInvite() && options.invites?.send !== undefined,
            canCreateServiceUsers: options.accounts.createService !== undefined && options.accounts.apiTokens !== undefined,
            canResetMfa: options.accounts.resetMfa !== undefined,
            rolesAtIdp: rolesAtIdp(),
          }),
        },
        commands: {
          createUser: async (call, input) => {
            seed();
            assertRolesExist(input.roles);
            const until = parseUntil(input.until);
            // Never the email itself: names show on schedules, feeds and public booking pages.
            const displayName = input.displayName?.trim() || nameFromEmail(input.email);
            if (input.password === undefined) {
              if (!canInvite()) throw new OperationError(400, "invites aren't set up here");
              if (rolesAtIdp()) toIdpRoles(input.roles); // refused before anything is created
              const result = await options.accounts.invite!({ email: input.email, displayName });
              if ("error" in result) {
                if (result.error === "idp") throw new OperationError(502, `the identity provider refused: ${result.message}`);
                throw new OperationError(409, "an account with that email already exists");
              }
              let granted = false;
              // Time-bound roles stay manual: the IdP can't expire them.
              if (until === null && rolesAtIdp()) {
                try {
                  granted = await pushRoles(result.id, input.roles);
                } catch (error) {
                  const why = error instanceof OperationError ? error.message : String(error);
                  throw new OperationError(502, `the account was made, but ${why}. Set their roles under Manage, then send a new invite link.`);
                }
              }
              if (!granted) replaceRoles(result.id, "manual", input.roles, until);
              return {
                id: result.id,
                invite: await deliver(call, { userId: result.id, email: input.email, displayName }, result.token, result.expiresAt, false),
              };
            }
            if (!options.accounts.create) throw new OperationError(400, "accounts with a password can't be created here");
            const result = await options.accounts.create({ email: input.email, password: input.password, displayName });
            if ("error" in result && result.error === "weak-password") throw new OperationError(400, result.reason);
            if ("error" in result) throw new OperationError(409, "an account with that email already exists");
            replaceRoles(result.id, "manual", input.roles, until);
            return { id: result.id };
          },
          createServiceUser: async (_call, input) => {
            seed();
            if (!options.accounts.createService || !options.accounts.apiTokens) throw new OperationError(400, "service accounts aren't set up here");
            assertRolesExist(input.roles);
            const until = parseUntil(input.until);
            const displayName = input.displayName?.trim() || nameFromEmail(input.email);
            const created = await options.accounts.createService({ email: input.email, displayName });
            if ("error" in created) throw new OperationError(409, "an account with that email already exists");
            // Roles at the IdP don't apply (no IdP identity): service accounts carry manual roles.
            replaceRoles(created.id, "manual", input.roles, until);
            const token = await options.accounts.apiTokens.create(created.id, { name: input.name?.trim() || "api", expiresDays: input.expiresDays });
            return { id: created.id, token: token.token, expiresAt: token.expiresAt?.toISOString() ?? null };
          },
          revokeApiToken: async (call, { userId, tokenId }) => {
            if (!options.accounts.apiTokens) throw new OperationError(400, "api tokens aren't set up here");
            assertTarget(call.userId, userId, "token-revoked by someone else");
            if (!(await options.accounts.apiTokens.revoke(tokenId, userId))) throw new OperationError(404, "no such token");
            return {};
          },
          invite: async (call, { userId }) => {
            if (!canInvite()) throw new OperationError(400, "invites aren't set up here");
            assertTarget(call.userId, userId, "invited");
            const account = (await options.accounts.list()).find((a) => a.id === userId);
            const result = account ? await need("reinvite")(userId) : ({ error: "not-found" } as const);
            if ("error" in result) {
              if (result.error === "idp") throw new OperationError(502, `the identity provider refused: ${result.message}`);
              if (result.error === "accepted") throw new OperationError(409, "they already accepted their invite");
              if (result.error === "erased") throw new OperationError(400, "this account was erased and can't be invited again");
              throw new OperationError(404, "no such account");
            }
            return deliver(call, { userId, email: account!.email, displayName: account!.displayName }, result.token, result.expiresAt, true);
          },
          revokeInvite: async (_call, { userId }) => {
            await need("revokeInvite")(userId);
            return {};
          },
          resetMfa: async (call, { userId }) => {
            // Root's second factor is reset only on the server (a CLI command), so a stolen admin session can't strip it.
            if (userId === root()) throw new OperationError(400, "root's two-step login can only be reset on the server");
            if (userId === call.userId) throw new OperationError(400, "you can't reset your own two-step login; remove factors on the Security page");
            await need("resetMfa")(userId);
            return {};
          },
          disableUser: async (call, { userId }) => {
            assertTarget(call.userId, userId, "disabled", true);
            await need("disable")(userId);
            return {};
          },
          enableUser: async (call, { userId }) => {
            assertTarget(call.userId, userId, "enabled");
            const result = await need("enable")(userId);
            if ("error" in result)
              throw new OperationError(400, result.error === "erased" ? "this account was erased and can't be brought back" : "no such account");
            return {};
          },
          revokeSessions: async (call, { userId }) => {
            assertTarget(call.userId, userId, "logged out by someone else");
            await need("revokeSessions")(userId);
            return {};
          },
          resetPassword: async (call, { userId, password }) => {
            assertTarget(call.userId, userId, "reset by someone else");
            const result = await need("resetPassword")(userId, password);
            if ("error" in result && result.error === "weak-password") throw new OperationError(400, result.reason);
            if ("error" in result) throw new OperationError(400, "this account has no password login (it signs in through the identity provider)");
            return {};
          },
          setOrgRoles: (_call, { userId, orgId, roles, until }) => {
            seed();
            assertRolesExist(roles);
            const untilMs = parseUntil(until);
            const sql = db();
            sql.transaction(() => {
              sql.prepare("DELETE FROM iam_org_role WHERE user_id = ? AND org_id = ?").run(userId, orgId);
              for (const role of new Set(roles))
                sql.prepare("INSERT INTO iam_org_role (user_id, org_id, role, until) VALUES (?, ?, ?, ?)").run(userId, orgId, role, untilMs);
            })();
            changed();
            return {};
          },
          setUserRoles: async (_call, { userId, roles, until }) => {
            seed();
            assertRolesExist(roles);
            const untilMs = parseUntil(until);
            // Time-bound roles stay manual: the IdP can't expire them.
            if (untilMs === null && rolesAtIdp() && (await pushRoles(userId, roles))) return {};
            replaceRoles(userId, "manual", roles, untilMs);
            return {};
          },
          putRole: (_call, { name, description, policies }) => {
            seed();
            const sql = db();
            const known = new Set((sql.prepare("SELECT name FROM iam_policy").all() as { name: string }[]).map((p) => p.name));
            const unknown = policies.filter((p) => !known.has(p));
            if (unknown.length > 0) throw new OperationError(400, `unknown policy: ${unknown.join(", ")}`);
            sql.transaction(() => {
              sql
                .prepare("INSERT INTO iam_role (name, description) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET description = excluded.description")
                .run(name, description);
              sql.prepare("DELETE FROM iam_role_policy WHERE role = ?").run(name);
              for (const policy of new Set(policies)) sql.prepare("INSERT INTO iam_role_policy (role, policy) VALUES (?, ?)").run(name, policy);
            })();
            changed();
            return {};
          },
          deleteRole: (_call, { name }) => {
            const sql = db();
            sql.transaction(() => {
              sql.prepare("DELETE FROM iam_user_role WHERE role = ?").run(name);
              sql.prepare("DELETE FROM iam_org_role WHERE role = ?").run(name);
              sql.prepare("DELETE FROM iam_role_policy WHERE role = ?").run(name);
              sql.prepare("DELETE FROM iam_role WHERE name = ?").run(name);
            })();
            changed();
            return {};
          },
          putPolicy: (_call, { name, description, document }) => {
            seed();
            if (name in managedPolicies) throw new OperationError(400, `${name} is managed and can't be changed`);
            const problems = document.statements.flatMap((statement, i) => statementProblems(statement).map((p) => `statement ${i + 1}: ${p}`));
            if (problems.length > 0) throw new OperationError(400, problems.join("; "));
            db()
              .prepare(
                `INSERT INTO iam_policy (name, description, document, managed) VALUES (?, ?, ?, 0)
                 ON CONFLICT (name) DO UPDATE SET description = excluded.description, document = excluded.document`,
              )
              .run(name, description, JSON.stringify(document));
            changed();
            return {};
          },
          deletePolicy: (_call, { name }) => {
            if (name in managedPolicies) throw new OperationError(400, `${name} is managed and can't be deleted`);
            const sql = db();
            sql.transaction(() => {
              sql.prepare("DELETE FROM iam_role_policy WHERE policy = ?").run(name);
              sql.prepare("DELETE FROM iam_policy WHERE name = ?").run(name);
            })();
            changed();
            return {};
          },
        },
      };
    },
  });

  return {
    module,

    /**
     * For the host's `authorize`, and vault-service's (its self-service
     * actions are allowed unless a policy explicitly denies them).
     */
    authorize(caller: Caller, action: string, resource?: ResourceCheck): boolean {
      return allowedFor(caller.userId, action, resource, caller.orgId, caller.auth);
    },

    /** Whether this account is root (e.g. to keep it out of vault-service's `linkByEmail`). */
    isRoot(userId: number): boolean {
      seed();
      return userId === root();
    },

    /** For vault-service's `onLogin`: OIDC role mapping, and default roles for new signups. */
    onLogin(event: IamLoginEvent): void {
      seed();
      if (event.created && options.defaultRoles?.length) {
        const known = roleNames();
        replaceRoles(
          event.userId,
          "manual",
          options.defaultRoles.filter((r) => known.has(r)),
        );
      }
      if (event.provider === "oidc" && options.oidc && event.claims) {
        const fromIdp = (options.oidc.rolesFromClaims ?? zitadelRoles)(event.claims);
        const known = roleNames();
        const mapped = fromIdp.map((r) => options.oidc!.roleMap[r]).filter((r): r is string => r !== undefined && known.has(r));
        replaceRoles(event.userId, "oidc", mapped);
      }
    },
  };
}

export type Iam = ReturnType<typeof createIam>;
