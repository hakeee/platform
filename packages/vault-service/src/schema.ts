import { sql } from "drizzle-orm";
import { index, primaryKey, sqliteTable, integer, text, blob, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * The one canonical form of an account email: trimmed and lowercased. Every
 * write goes through this, so the binary-unique column and the
 * `lower(email)` unique index agree, and logins/resets/OIDC matches can't
 * split one mailbox into case-variant duplicate accounts.
 */
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

/**
 * These three tables are the whole of what this library owns in the
 * database: who a user is, how they authenticate, and what unwraps their
 * vault's Data Encryption Key. A consuming app's own tables reference
 * `user.id` via `.references(() => user.id)` the same way any other
 * foreign key would, so this schema is meant to be imported into (not
 * duplicated by) the app's own schema module and migrated together with
 * it as one database - this package does not run its own migrations.
 *
 * `label` and the DEK-wrapping columns below hold application-level
 * ciphertext (iv || ciphertext || authTag) or key material, never
 * plaintext secrets - see ../crypto/aes.ts.
 */

export const user = sqliteTable(
  "user",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    displayName: text("display_name").notNull(),
    email: text("email").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /** Set when an admin disables the account: no logins, existing sessions end. */
    disabledAt: integer("disabled_at", { mode: "timestamp_ms" }),
    /**
     * Set by erasure: terminal. An erased account can't be enabled or re-invited —
     * without this marker, enable+reinvite resurrects the erased id (and its whole
     * app-side history) for whoever holds the new link.
     */
    erasedAt: integer("erased_at", { mode: "timestamp_ms" }),
    /** Sessions that logged in before this are no longer valid ("log out everywhere"). */
    sessionsValidAfter: integer("sessions_valid_after", { mode: "timestamp_ms" }),
    /** Last completed login (dormant-account reviews; survives session pruning). */
    lastLoginAt: integer("last_login_at", { mode: "timestamp_ms" }),
    /** Known-device epoch: bumped on password rotation/disable so old device cookies stop counting. */
    devicesEpoch: integer("devices_epoch").notNull().default(0),
    /** Set when the person proved they own `email` (verification link, or a verified OIDC claim). */
    emailVerifiedAt: integer("email_verified_at", { mode: "timestamp_ms" }),
    /**
     * A service account (machine principal), not a person: no login password, no
     * vault, no passkeys — it authenticates with API tokens (`user_api_token`) and
     * acts through IAM roles like any other user. Humans may also hold tokens.
     */
    isServiceAccount: integer("is_service_account", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [uniqueIndex("user_email_lower_unique").on(sql`lower(${t.email})`)],
);

export const userIdentity = sqliteTable(
  "user_identity",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => user.id),
    provider: text("provider", { enum: ["local", "oidc"] }).notNull(),
    issuer: text("issuer"),
    subject: text("subject"),
    passwordHash: text("password_hash"),
    /** Admin-set temporary passwords must be replaced at first login (accounts.create / resetPassword). */
    mustChangePassword: integer("must_change_password", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [
    index("user_identity_user_provider_idx").on(t.userId, t.provider),
    uniqueIndex("user_identity_provider_issuer_subject_unique").on(t.provider, t.issuer, t.subject),
  ],
);

export const vaultUnlockMethod = sqliteTable(
  "vault_unlock_method",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => user.id),
    method: text("method", { enum: ["password", "passkey", "recovery"] }).notNull(),
    label: blob("label", { mode: "buffer" }), // encrypted
    wrappedDek: blob("wrapped_dek", { mode: "buffer" }).notNull(),
    kdfSalt: blob("kdf_salt", { mode: "buffer" }), // password only
    kdfParams: text("kdf_params"), // password only, JSON string
    credentialId: text("credential_id"), // passkey only
    publicKey: blob("public_key", { mode: "buffer" }), // passkey only - needed to verify a later assertion
    counter: integer("counter"), // passkey only - signature counter, clone detection
    prfSalt: blob("prf_salt", { mode: "buffer" }), // passkey only
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("vault_unlock_method_user_method_idx").on(t.userId, t.method),
    uniqueIndex("vault_unlock_method_credential_unique").on(t.credentialId),
    // Exactly one password slot per user: concurrent first unlocks race to bootstrap, and
    // the loser must fail rather than cache a second DEK nobody else can unlock with.
    uniqueIndex("vault_unlock_method_one_password_unique")
      .on(t.userId)
      .where(sql`${t.method} = 'password'`),
  ],
);

/**
 * Second login factors (MFA) for email + password logins, separate from
 * vault unlock methods: login happens before the vault is open, so nothing
 * here is wrapped with the vault. `secret` (TOTP) is encrypted with the
 * server's MFA key; recovery codes are stored as hashes only.
 */
export const userMfaFactor = sqliteTable(
  "user_mfa_factor",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => user.id),
    kind: text("kind", { enum: ["totp", "passkey", "recovery"] }).notNull(),
    label: text("label"),
    secret: blob("secret", { mode: "buffer" }), // totp only, encrypted
    lastStep: integer("last_step"), // totp only - the last accepted time step, against replays
    credentialId: text("credential_id"), // passkey only
    publicKey: blob("public_key", { mode: "buffer" }), // passkey only
    counter: integer("counter"), // passkey only
    codes: text("codes"), // recovery only - JSON array of hashes of the unused codes ("h1:" + HMAC under the MFA key; older rows plain sha256)
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("user_mfa_factor_user_idx").on(t.userId), uniqueIndex("user_mfa_factor_credential_unique").on(t.credentialId)],
);

/**
 * Invites: an account an admin made, waiting for its person. The link's
 * token is only stored as a sha256 hash. Single mode: the link sets the
 * login password. OIDC: the link ties the person's IdP login to the
 * account, so no email matching is needed.
 */
export const userInvite = sqliteTable(
  "user_invite",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => user.id),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    acceptedAt: integer("accepted_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("user_invite_user_idx").on(t.userId)],
);

/**
 * Sessions ended by logging out. Session cookies are stateless, so without
 * this a copy of the cookie would keep working after logout. Rows are kept
 * a while longer than any session can live, then pruned.
 */
/**
 * One-time links sent to an email address: proving ownership of the account's
 * address (`verify`), resetting the login password (`reset`), or moving the
 * account to a new address (`change-email`, whose new address is `newEmail`).
 * Only the token's sha256 is stored, like invites. A token proves control of the
 * address it was sent to — nothing about the vault: resetting the login password
 * never touches the vault passphrase or its unlock methods.
 */
export const userEmailToken = sqliteTable(
  "user_email_token",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => user.id),
    kind: text("kind", { enum: ["reset", "verify", "change-email", "login"] }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    newEmail: text("new_email"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    usedAt: integer("used_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("user_email_token_user_kind_idx").on(t.userId, t.kind)],
);

/**
 * Server-side login sessions: one row per completed login. The encrypted session
 * cookie carries the login's data, but this table decides whether the login still
 * exists, and is what device lists and per-session revocation read. Only the
 * session id's hash is stored (the vault cache keys on the plaintext id at
 * runtime, from the cookie); lookups go by hash.
 */
export const userSession = sqliteTable(
  "user_session",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sessionIdHash: text("session_id_hash").notNull().unique(),
    /** The IdP session id (OIDC `sid` claim) for back-channel logout by sid; null for local logins. */
    sid: text("sid"),
    userId: integer("user_id")
      .notNull()
      .references(() => user.id),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /** When the login completed; the maximum login age runs from here. */
    authAt: integer("auth_at", { mode: "timestamp_ms" }).notNull(),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("user_session_user_idx").on(t.userId, t.revokedAt, t.lastSeenAt),
    index("user_session_expires_idx").on(t.expiresAt),
    index("user_session_sid_idx").on(t.sid),
  ],
);

/**
 * API tokens (personal access tokens for people, the only login for service
 * accounts). Only the token's sha256 is stored; the token itself is shown once
 * at creation. A token authenticates as its user — IAM roles decide what it may
 * do — and carries no vault: token callers reach `vault: false` operations only.
 */
export const userApiToken = sqliteTable(
  "user_api_token",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => user.id),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("user_api_token_user_idx").on(t.userId)],
);

/**
 * Failed-attempt counters (`createDbAttemptLimiter`): one row per bucketed key,
 * so throttling survives restarts (and is shared if the API ever replicates —
 * the vault DEK cache remains per-process by design). `strikes`/`strike_until`
 * carry the escalating-block memory; expired rows are pruned opportunistically.
 */
export const authAttemptBucket = sqliteTable(
  "auth_attempt_bucket",
  {
    bucket: text("bucket").notNull(),
    key: text("key").notNull(),
    count: integer("count").notNull(),
    resetAt: integer("reset_at", { mode: "timestamp_ms" }).notNull(),
    strikes: integer("strikes").notNull().default(0),
    strikeUntil: integer("strike_until", { mode: "timestamp_ms" }),
  },
  (t) => [
    primaryKey({ columns: [t.bucket, t.key] }),
    index("auth_attempt_bucket_reset_idx").on(t.resetAt),
    index("auth_attempt_bucket_strike_idx").on(t.strikeUntil),
  ],
);

export const revokedSession = sqliteTable(
  "revoked_session",
  {
    sessionId: text("session_id").primaryKey(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("revoked_session_revoked_idx").on(t.revokedAt)],
);
