import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { hashPassword } from "./auth/password.js";
import { normalizeEmail, user, userIdentity, userInvite, userMfaFactor, vaultUnlockMethod } from "./schema.js";
import type { SessionCache } from "./sessionCache.js";
import { createInviteStore, type InviteState } from "./invites.js";
import { createEmailTokenStore, type EmailTokenKind } from "./emailTokens.js";
import { authAttemptBucket, userApiToken, userEmailToken, userSession } from "./schema.js";
import { createSessionStore } from "./sessions.js";
import { passwordPolicyProblem, type PasswordPolicy } from "./auth/passwordPolicy.js";
import { createApiTokenStore } from "./apiTokens.js";
import type { IdentityProvisioner } from "./provisioning/index.js";

/**
 * Accounts made by the app rather than by signing up - e.g. an admin
 * creating one when signup is `"closed"`. Matches module-host IAM's
 * `IamAccounts`. Creating one sets a login password only; the person picks
 * their own vault passphrase on first unlock, so whoever created the
 * account can't read their data.
 */
export interface AccountStoreOptions {
  sessionCache?: SessionCache;
  /** OIDC: create invited people at the IdP too (e.g. `createZitadelProvisioner`). */
  provisioner?: IdentityProvisioner;
  /** How long invite links work. Default 7 days. */
  inviteDays?: number;
  /** The password policy for `create`/`resetPassword` (minimum length + breached check, as on the auth routes). */
  passwordPolicy?: PasswordPolicy;
  /**
   * Privileged account operations, for an audit trail: disable/enable/resetPassword/
   * resetMfa/revokeSessions/erase with target and outcome. No actor (the store
   * doesn't know who called — wire your IAM/CLI layer's actor alongside, e.g. via
   * module-host's audit module onOperation). Failures are logged, never thrown.
   */
  onAccountEvent?: (event: { action: string; targetUserId: number; outcome: "ok" | "failed" }) => void | Promise<void>;
}

export function createAccountStore(db: BetterSQLite3Database<any>, options: AccountStoreOptions = {}) {
  const invites = createInviteStore(db, { days: options.inviteDays });
  const emailTokens = createEmailTokenStore(db);
  const apiTokens = createApiTokenStore(db);
  const accountEvent = (action: string, targetUserId: number, outcome: "ok" | "failed") => {
    if (!options.onAccountEvent) return;
    void Promise.resolve()
      .then(() => options.onAccountEvent!({ action, targetUserId, outcome }))
      .catch((error) => console.error("vault-service: onAccountEvent failed", error));
  };
  const provisioner = options.provisioner;
  /** The person's subject at the provisioning IdP, if they have one there. */
  const idpSubject = (userId: number) =>
    provisioner
      ? (db
          .select({ subject: userIdentity.subject })
          .from(userIdentity)
          .where(and(eq(userIdentity.userId, userId), eq(userIdentity.provider, "oidc"), eq(userIdentity.issuer, provisioner.issuer)))
          .get()?.subject ?? undefined)
      : undefined;

  /** Ends every session of the user: cookies from before now stop counting, and unlocked vaults lock. */
  const endSessions = (userId: number, extra: Partial<typeof user.$inferInsert> = {}) => {
    db.update(user)
      .set({ sessionsValidAfter: new Date(), devicesEpoch: sql`${user.devicesEpoch} + 1`, ...extra })
      .where(eq(user.id, userId))
      .run();
    createSessionStore(db).revokeAllForUser(userId);
    // Tokens are logins too: every forced sign-out (disable, password/MFA reset,
    // revoke everywhere) ends them, so re-enabling can't resurrect a minted token.
    apiTokens.revokeAll(userId);
    // Open email links and invites die too — otherwise re-enabling the account
    // revives a reset/sign-in link issued before the sign-out.
    emailTokens.revokeAll(userId);
    invites.revoke(userId);
    options.sessionCache?.dropUser(userId);
  };

  return {
    /**
     * `mfa`: has an authenticator app or login passkey. `login`: has a way
     * to log in (a password or an IdP identity). `invite`: their latest
     * invite, if they ever had one.
     */
    async list(): Promise<
      {
        id: number;
        email: string;
        displayName: string;
        /** A machine account: token login only, no password, no vault. */
        service: boolean;
        disabled: boolean;
        /** Erasure is terminal (erased_at set): enable/reinvite refuse these. */
        erased: boolean;
        /** Last completed login, ISO, or null if never (dormant-account reviews). */
        lastLoginAt: string | null;
        /** Account creation time, ISO (dormant reviews: never-logged-in vs long-dormant). */
        createdAt: string;
        mfa: boolean;
        login: boolean;
        /** The person proved they own `email` (verification link, or a verified OIDC claim). */
        emailVerified: boolean;
        invite: { state: InviteState; expiresAt: string } | null;
      }[]
    > {
      const rows = await db
        .select({
          id: user.id,
          email: user.email,
          displayName: user.displayName,
          disabledAt: user.disabledAt,
          erasedAt: user.erasedAt,
          lastLoginAt: user.lastLoginAt,
          createdAt: user.createdAt,
          emailVerifiedAt: user.emailVerifiedAt,
          isServiceAccount: user.isServiceAccount,
        })
        .from(user)
        .orderBy(asc(user.id));
      const withMfa = new Set(
        db
          .select({ userId: userMfaFactor.userId })
          .from(userMfaFactor)
          .where(ne(userMfaFactor.kind, "recovery"))
          .all()
          .map((r) => r.userId),
      );
      const withLogin = new Set(
        db
          .select({ userId: userIdentity.userId })
          .from(userIdentity)
          .all()
          .map((r) => r.userId),
      );
      return rows.map(({ disabledAt, erasedAt, lastLoginAt, createdAt, emailVerifiedAt, isServiceAccount, ...rest }) => ({
        ...rest,
        service: isServiceAccount,
        disabled: disabledAt !== null,
        erased: erasedAt !== null,
        lastLoginAt: lastLoginAt?.toISOString() ?? null,
        createdAt: createdAt.toISOString(),
        emailVerified: emailVerifiedAt !== null,
        mfa: withMfa.has(rest.id),
        login: withLogin.has(rest.id),
        invite: invites.state(rest.id),
      }));
    },

    /**
     * Removes every second factor (lost phone, lost security key). If two-step
     * login is required, the person sets one up again at their next login.
     * Their sessions end too: whoever has the lost device shouldn't stay in.
     */
    async resetMfa(userId: number): Promise<void> {
      db.delete(userMfaFactor).where(eq(userMfaFactor.userId, userId)).run();
      endSessions(userId);
      accountEvent("resetMfa", userId, "ok");
    },

    /** No logins, and current sessions end (pass `sessionCache` so unlocked vaults lock right away too). */
    async disable(userId: number): Promise<void> {
      endSessions(userId, { disabledAt: new Date() });
      accountEvent("disable", userId, "ok");
    },

    async enable(userId: number): Promise<{ ok: true } | { error: "not-found" | "erased" }> {
      const [row] = await db.select({ erasedAt: user.erasedAt }).from(user).where(eq(user.id, userId));
      if (!row) {
        accountEvent("enable", userId, "failed");
        return { error: "not-found" };
      }
      if (row.erasedAt) {
        accountEvent("enable", userId, "failed");
        return { error: "erased" };
      }
      db.update(user).set({ disabledAt: null }).where(eq(user.id, userId)).run();
      accountEvent("enable", userId, "ok");
      return { ok: true };
    },

    /** "Log out everywhere". */
    /** Renames the account (what schedules, feeds and booking pages show). */
    async setDisplayName(userId: number, displayName: string): Promise<{ ok: true } | { error: "not-found" }> {
      const name = displayName.trim();
      if (!name) throw new Error("a display name can't be empty");
      const updated = db.update(user).set({ displayName: name }).where(eq(user.id, userId)).returning({ id: user.id }).all();
      return updated.length > 0 ? { ok: true } : { error: "not-found" };
    },

    async revokeSessions(userId: number): Promise<void> {
      endSessions(userId);
      accountEvent("revokeSessions", userId, "ok");
    },

    /**
     * Incident response: ends every login, token, open email link and invite of
     * EVERY account (and locks their vaults in this process). Logins must be
     * remade afterwards; vault passphrases are untouched. Returns how many
     * account rows it touched.
     */
    async revokeEverywhere(): Promise<{ users: number }> {
      const ids = db
        .select({ id: user.id })
        .from(user)
        .all()
        .map((r) => r.id);
      for (const id of ids) endSessions(id);
      return { users: ids.length };
    },

    /**
     * A new login password (e.g. temporary, set by an admin). Never touches
     * the vault: its passphrase can't be reset, only recovered with the
     * person's own recovery key. Accounts without a local login (OIDC) can't.
     * Their sessions end: whoever was logged in with the old password is out.
     */
    async resetPassword(userId: number, password: string): Promise<{ ok: true } | { error: "no-local-login" } | { error: "weak-password"; reason: string }> {
      // No local login wins over a weak one: there's nothing to set a password on.
      const [identity] = await db
        .select({ id: userIdentity.id })
        .from(userIdentity)
        .where(and(eq(userIdentity.userId, userId), eq(userIdentity.provider, "local")));
      if (!identity) {
        accountEvent("resetPassword", userId, "failed");
        return { error: "no-local-login" };
      }
      const problem = await passwordPolicyProblem(password, options.passwordPolicy, "password");
      if (problem) return { error: "weak-password", reason: problem };
      const passwordHash = await hashPassword(password);
      const updated = db
        .update(userIdentity)
        .set({ passwordHash, mustChangePassword: true })
        .where(and(eq(userIdentity.userId, userId), eq(userIdentity.provider, "local")))
        .returning({ id: userIdentity.id })
        .all();
      if (updated.length === 0) return { error: "no-local-login" };
      // A reset password means whoever was logged in with the old one is out.
      endSessions(userId);
      accountEvent("resetPassword", userId, "ok");
      return { ok: true };
    },

    /**
     * Everything vault-service holds about the person, for a data-subject access
     * request: JSON-safe metadata only — never password hashes, token hashes,
     * wrapped DEKs, TOTP secrets or recovery-code hashes (those prove/grant
     * access; a DSAR export must not become a credential bundle). Identity
     * providers' own copies and app-side module data are the app's to add (its
     * privacy hooks); hand this result to the subject, or include it in yours.
     */
    async export(userId: number): Promise<Record<string, unknown> | { error: "not-found" }> {
      const [row] = await db.select().from(user).where(eq(user.id, userId));
      if (!row) return { error: "not-found" };
      const iso = (d: Date | null) => (d === null ? null : d.toISOString());
      const buckets = db
        .select()
        .from(authAttemptBucket)
        .where(
          sql`${authAttemptBucket.key} = ${row.email} OR ${authAttemptBucket.key} LIKE ${`${row.email.replace(/[\\%_]/g, (c) => `\\${c}`)} %`} ESCAPE '\\' OR ${authAttemptBucket.key} = ${String(userId)} OR ${authAttemptBucket.key} LIKE ${`${userId}:%`}`,
        )
        .all();
      return {
        user: {
          id: row.id,
          email: row.email,
          displayName: row.displayName,
          createdAt: iso(row.createdAt),
          lastLoginAt: iso(row.lastLoginAt),
          disabledAt: iso(row.disabledAt),
          erasedAt: iso(row.erasedAt),
          emailVerifiedAt: iso(row.emailVerifiedAt),
          service: row.isServiceAccount,
        },
        identities: db
          .select({
            provider: userIdentity.provider,
            issuer: userIdentity.issuer,
            subject: userIdentity.subject,
            hasPassword: sql<boolean>`${userIdentity.passwordHash} IS NOT NULL`,
          })
          .from(userIdentity)
          .where(eq(userIdentity.userId, userId))
          .all()
          .map((r) => ({ provider: r.provider, issuer: r.issuer, subject: r.subject, hasPassword: Boolean(r.hasPassword) })),
        mfaFactors: db
          .select({
            kind: userMfaFactor.kind,
            label: userMfaFactor.label,
            credentialId: userMfaFactor.credentialId,
            codes: userMfaFactor.codes,
            createdAt: userMfaFactor.createdAt,
            lastUsedAt: userMfaFactor.lastUsedAt,
          })
          .from(userMfaFactor)
          .where(eq(userMfaFactor.userId, userId))
          .all()
          .map((r) => ({
            kind: r.kind,
            label: r.label,
            credentialId: r.credentialId,
            createdAt: iso(r.createdAt),
            lastUsedAt: iso(r.lastUsedAt),
            ...(r.kind === "recovery" ? { remaining: (JSON.parse(r.codes ?? "[]") as string[]).length } : {}),
          })),
        unlockMethods: db
          .select({
            method: vaultUnlockMethod.method,
            credentialId: vaultUnlockMethod.credentialId,
            createdAt: vaultUnlockMethod.createdAt,
            lastUsedAt: vaultUnlockMethod.lastUsedAt,
          })
          .from(vaultUnlockMethod)
          .where(eq(vaultUnlockMethod.userId, userId))
          .all()
          .map((r) => ({ method: r.method, credentialId: r.credentialId, createdAt: iso(r.createdAt), lastUsedAt: iso(r.lastUsedAt) })),
        sessions: db
          .select({
            createdAt: userSession.createdAt,
            authAt: userSession.authAt,
            lastSeenAt: userSession.lastSeenAt,
            expiresAt: userSession.expiresAt,
            ip: userSession.ip,
            userAgent: userSession.userAgent,
            revokedAt: userSession.revokedAt,
          })
          .from(userSession)
          .where(eq(userSession.userId, userId))
          .all()
          .map((r) => ({
            createdAt: iso(r.createdAt),
            authAt: iso(r.authAt),
            lastSeenAt: iso(r.lastSeenAt),
            expiresAt: iso(r.expiresAt),
            ip: r.ip,
            userAgent: r.userAgent,
            revokedAt: iso(r.revokedAt),
          })),
        apiTokens: db
          .select({
            name: userApiToken.name,
            createdAt: userApiToken.createdAt,
            lastUsedAt: userApiToken.lastUsedAt,
            expiresAt: userApiToken.expiresAt,
            revokedAt: userApiToken.revokedAt,
          })
          .from(userApiToken)
          .where(eq(userApiToken.userId, userId))
          .all()
          .map((r) => ({ name: r.name, createdAt: iso(r.createdAt), lastUsedAt: iso(r.lastUsedAt), expiresAt: iso(r.expiresAt), revokedAt: iso(r.revokedAt) })),
        invites: db
          .select({ createdAt: userInvite.createdAt, expiresAt: userInvite.expiresAt, acceptedAt: userInvite.acceptedAt, revokedAt: userInvite.revokedAt })
          .from(userInvite)
          .where(eq(userInvite.userId, userId))
          .all()
          .map((r) => ({ createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt), acceptedAt: iso(r.acceptedAt), revokedAt: iso(r.revokedAt) })),
        emailTokens: db
          .select({
            kind: userEmailToken.kind,
            newEmail: userEmailToken.newEmail,
            createdAt: userEmailToken.createdAt,
            expiresAt: userEmailToken.expiresAt,
            usedAt: userEmailToken.usedAt,
            revokedAt: userEmailToken.revokedAt,
          })
          .from(userEmailToken)
          .where(eq(userEmailToken.userId, userId))
          .all()
          .map((r) => ({
            kind: r.kind,
            newEmail: r.newEmail,
            createdAt: iso(r.createdAt),
            expiresAt: iso(r.expiresAt),
            usedAt: iso(r.usedAt),
            revokedAt: iso(r.revokedAt),
          })),
        // Bucket names + counts only: the keys themselves are emails/IPs of attempts.
        attemptBuckets: buckets.map((b) => ({ bucket: b.bucket, count: b.count, resetAt: iso(b.resetAt) })),
      };
    },

    /**
     * Erasure (GDPR): the person is gone, the row stays so the app's foreign
     * keys and history still resolve. Name and email are replaced, every login
     * identity is removed, and every vault unlock method is deleted, which
     * destroys the wrapped keys: data encrypted with their vault becomes
     * unreadable for good. Only for a disabled account, as a deliberate
     * second step after offboarding.
     */
    async erase(
      userId: number,
      options: { displayName?: string } = {},
    ): Promise<{ ok: true; idp?: "removed" | "failed" } | { error: "not-found" | "not-disabled" }> {
      const [row] = await db.select({ disabledAt: user.disabledAt, email: user.email }).from(user).where(eq(user.id, userId));
      if (!row) {
        accountEvent("erase", userId, "failed");
        return { error: "not-found" };
      }
      if (!row.disabledAt) {
        accountEvent("erase", userId, "failed");
        return { error: "not-disabled" };
      }
      // The IdP holds their name and email too. Best effort: erasure here goes ahead either way, and says if it didn't work there.
      const subject = idpSubject(userId);
      let idp: "removed" | "failed" | undefined;
      if (subject && provisioner)
        idp = await provisioner.removeUser(subject).then(
          () => "removed" as const,
          () => "failed" as const,
        );
      db.transaction((tx) => {
        tx.delete(userIdentity).where(eq(userIdentity.userId, userId)).run();
        tx.delete(vaultUnlockMethod).where(eq(vaultUnlockMethod.userId, userId)).run();
        tx.delete(userMfaFactor).where(eq(userMfaFactor.userId, userId)).run();
        tx.delete(userInvite).where(eq(userInvite.userId, userId)).run();
        tx.delete(userEmailToken).where(eq(userEmailToken.userId, userId)).run();
        tx.delete(userSession).where(eq(userSession.userId, userId)).run();
        // revoked_session rows keyed by the person's old session ids become
        // unlinkable once the rows above are gone, and age-prune on their own.
        tx.delete(userApiToken).where(eq(userApiToken.userId, userId)).run();
        // Throttle buckets keyed by their email / ip pair or user id hold the erased
        // address verbatim — and a re-registration with it would inherit the blocks.
        const likePrefix = `${row.email.replace(/[\\%_]/g, (c) => `\\${c}`)} %`;
        tx.delete(authAttemptBucket)
          .where(
            sql`${authAttemptBucket.key} = ${row.email} OR ${authAttemptBucket.key} LIKE ${likePrefix} ESCAPE '\\' OR ${authAttemptBucket.key} = ${String(userId)} OR ${authAttemptBucket.key} LIKE ${`${userId}:%`}`,
          )
          .run();
        tx.update(user)
          .set({
            displayName: options.displayName ?? `Erased user #${userId}`,
            email: `erased-${userId}@erased.invalid`,
            emailVerifiedAt: null,
            erasedAt: new Date(),
            sessionsValidAfter: new Date(),
          })
          .where(eq(user.id, userId))
          .run();
      });
      endSessions(userId);
      accountEvent("erase", userId, "ok");
      return idp ? { ok: true, idp } : { ok: true };
    },

    /**
     * An account waiting for its person, with a one-time link (`token`,
     * shown once; the app emails it). Single mode: the link sets their
     * password. OIDC: it ties their IdP login to this account. With a
     * provisioner, they're created at the IdP too, and `idpInvite` has the
     * IdP email them how to set up their sign-in.
     */
    async invite(input: {
      email: string;
      displayName: string;
      idpInvite?: boolean;
    }): Promise<{ id: number; token: string; expiresAt: Date } | { error: "email-taken" } | { error: "idp"; message: string }> {
      const email = normalizeEmail(input.email);
      const [existing] = await db
        .select({ id: user.id })
        .from(user)
        .where(sql`lower(${user.email}) = ${email}`);
      if (existing) return { error: "email-taken" };
      let subject: string | undefined;
      if (provisioner) {
        try {
          ({ subject } = await provisioner.createUser({ email, displayName: input.displayName }));
        } catch (error) {
          return { error: "idp", message: error instanceof Error ? error.message : String(error) };
        }
      }
      const created = db.transaction((tx) => {
        const row = tx.insert(user).values({ email, displayName: input.displayName, createdAt: new Date() }).returning().get();
        if (subject && provisioner) tx.insert(userIdentity).values({ userId: row.id, provider: "oidc", issuer: provisioner.issuer, subject }).run();
        return row;
      });
      if (subject && input.idpInvite) {
        try {
          await provisioner!.sendInvite(subject);
        } catch (error) {
          return { error: "idp", message: `account created, but the IdP's invite email failed: ${error instanceof Error ? error.message : String(error)}` };
        }
      }
      return { id: created.id, ...invites.issue(created.id) };
    },

    /** A new link for someone who hasn't accepted yet; the old one stops working. With `idpInvite`, the IdP emails them again too. */
    async reinvite(
      userId: number,
      opts: { idpInvite?: boolean } = {},
    ): Promise<{ token: string; expiresAt: Date } | { error: "not-found" | "accepted" | "erased" } | { error: "idp"; message: string }> {
      const [row] = await db.select({ id: user.id, erasedAt: user.erasedAt }).from(user).where(eq(user.id, userId));
      if (!row) return { error: "not-found" };
      if (row.erasedAt) return { error: "erased" };
      if (invites.state(userId)?.state === "accepted") return { error: "accepted" };
      const subject = idpSubject(userId);
      if (subject && opts.idpInvite) {
        try {
          await provisioner!.sendInvite(subject);
        } catch (error) {
          return { error: "idp", message: error instanceof Error ? error.message : String(error) };
        }
      }
      return invites.issue(userId);
    },

    /** The open invite link stops working (the account stays; disable it to keep them out entirely). */
    /**
     * Replaces the person's roles at the IdP (`provisioner.setRoles`): the
     * role keys their next ID token carries. `no-idp`: they have no login at
     * the provisioning IdP, or it can't grant roles.
     */
    async setIdpRoles(userId: number, roles: readonly string[]): Promise<{ ok: true } | { error: "no-idp" } | { error: "idp"; message: string }> {
      const subject = idpSubject(userId);
      if (!subject || !provisioner?.setRoles) return { error: "no-idp" };
      try {
        await provisioner.setRoles(subject, roles);
        return { ok: true };
      } catch (error) {
        return { error: "idp", message: error instanceof Error ? error.message : String(error) };
      }
    },

    async revokeInvite(userId: number): Promise<void> {
      invites.revoke(userId);
    },

    /**
     * A one-time email link token (password reset, email verification, email
     * change), for apps that run their own flow instead of the auth routes.
     * Only its hash is stored; issuing one revokes earlier open ones of the kind.
     */
    issueEmailToken(userId: number, kind: EmailTokenKind, options: { newEmail?: string; minutes?: number } = {}): { token: string; expiresAt: Date } {
      return emailTokens.issue(userId, kind, options);
    },

    async create(input: {
      email: string;
      /** Required unless `service`: a service account has no password login. */
      password?: string;
      displayName: string;
      /** A machine account: token login only, no password identity, no vault. */
      service?: boolean;
    }): Promise<{ id: number } | { error: "email-taken" } | { error: "weak-password"; reason: string }> {
      const email = normalizeEmail(input.email);
      const [existing] = await db
        .select({ id: user.id })
        .from(user)
        .where(sql`lower(${user.email}) = ${email}`);
      if (existing) return { error: "email-taken" };
      if (input.service) {
        const [created] = await db.insert(user).values({ email, displayName: input.displayName, createdAt: new Date(), isServiceAccount: true }).returning();
        if (!created) throw new Error("user insert returned no row");
        return { id: created.id };
      }
      if (!input.password) throw new Error("create needs a password (or service: true)");
      const problem = await passwordPolicyProblem(input.password, options.passwordPolicy, "password");
      if (problem) return { error: "weak-password", reason: problem };
      const passwordHash = await hashPassword(input.password);
      const [created] = await db.insert(user).values({ email, displayName: input.displayName, createdAt: new Date() }).returning();
      if (!created) throw new Error("user insert returned no row");
      await db.insert(userIdentity).values({ userId: created.id, provider: "local", passwordHash, mustChangePassword: true });
      return { id: created.id };
    },

    /** A machine account, as module-host's IAM asks for one (`createServiceUser`). */
    async createService(input: { email: string; displayName: string }): Promise<{ id: number } | { error: "email-taken" }> {
      const created = await this.create({ ...input, service: true });
      if ("error" in created && created.error !== "email-taken") throw new Error(created.error);
      return created as { id: number } | { error: "email-taken" };
    },

    /** Creates (or revokes) API tokens server-side, for apps/admin tools managing them. */
    apiTokens,
  };
}

export type AccountStore = ReturnType<typeof createAccountStore>;
