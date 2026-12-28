# vault-service

A self-hosted "bring your own encrypted vault" user service: password /
passkey / recovery-key unlock over a single Data Encryption Key, `none` /
`single` / `oidc` auth modes, and a headless React frontend with no
styling opinions.

Extracted from Ebba, a personal journaling app -
every crypto decision here was made for that app's actual threat model
(self-hosted, single-user-first, AES-256-GCM everywhere, Argon2id for
passwords), not as a generic "crypto library." Read the source comments
before changing a default.

## Packages

- **`packages/server`** (`@hakeee/vault-service`) - Node/Fastify. Crypto
  primitives, auth modes, the `user`/`user_identity`/`vault_unlock_method`
  schema (Drizzle), and route factories you mount into your own Fastify
  app.
- **`packages/react`** (`@hakeee/vault-service-react`) - headless hooks
  (`useLogin`, `useUnlockWithPassword`, `useVaultGate`, ...) and browser
  WebAuthn helpers. No components, no CSS - bring your own UI.

## Status

v0.1 (server package) and v0.2 (headless React package) are done. The
server package also owns its tables' migrations, and since 0.2.0 hands
out per-feature encryption scopes instead of the raw key. See `ROADMAP.md`.

## Installing

Not on npm. Each `v*` tag builds release tarballs on GitHub; depend on the release URL:

```json
"@hakeee/vault-service": "https://github.com/hakeee/platform/releases/download/vault-service-v0.3.0/hakeee-vault-service-0.3.0.tgz",
"@hakeee/vault-service-react": "https://github.com/hakeee/platform/releases/download/vault-service-react-v0.3.0/hakeee-vault-service-react-0.3.0.tgz"
```

Apps that work on this repo alongside install it from a sibling checkout instead (`link:`). The
release tarballs hold only the build: their `exports` point at `dist/`, while a linked checkout
resolves the `development` condition to `src/`.

## Using it

Call `migrateVaultService(db)` on boot, before your own migrations (see
"Database" below), then mount the routes:

```ts
import Fastify from "fastify";
import secureSession from "@fastify/secure-session";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import {
  migrateVaultService,
  createAuthRoutes,
  createVaultRoutes,
  createInternalRoutes,
  createRequireAuth,
  createSessionCache,
} from "@hakeee/vault-service";

const app = Fastify();
// The encrypted session cookie these routes read/write (typedSession casts request.session).
app.register(secureSession, {
  key: Buffer.from(process.env.SESSION_SECRET!, "hex"), // 32 bytes: openssl rand -hex 32
  cookie: { path: "/", httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" },
});
const sessionCache = createSessionCache(30 * 60 * 1000); // idle-lock after 30 min
sessionCache.startSweep(); // notice idle timeouts promptly (lock events) instead of on next read

migrateVaultService(db);
migrate(db, { migrationsFolder: "./migrations" }); // your app's own

const requireAuth = createRequireAuth("single", { db, origins: ["https://your-app"] });
app.register(
  createAuthRoutes({ db, mode: "single", postLoginRedirectUrl: "https://your-app", webOrigins: ["https://your-app"], sessionCache }),
  { prefix: "/auth" },
);
app.register(createInternalRoutes({ workerSecret: process.env.WORKER_SECRET!, sessionCache }), { prefix: "/internal" });
app.register(async (protected_) => {
  protected_.addHook("onRequest", requireAuth);
  protected_.register(
    createVaultRoutes({
      db,
      mode: "single",
      webauthn: { rpID: "your-app", rpName: "Your App", origin: "https://your-app" },
      noneMode: { placeholderEmail: "local@test.internal", placeholderDisplayName: "Me" },
      sessionCache,
      webOrigins: ["https://your-app"],
    }),
    { prefix: "/vault" },
  );
});
await app.listen({ port: 3000 });
```

Notes on the wiring that bite if skipped: the session plugin must be
registered before the routes (first request 500s otherwise, with no
boot-time diagnostic); `sessionCache` must be the *same instance* passed
to auth, vault and internal routes (logout only drops the DEK from the
cache it can see); `db` on `createRequireAuth` is what makes disabled
accounts and ended sessions stop working on your own routes; and
`/internal` must not be reachable from the public internet (worker
secret only). In production (`NODE_ENV=production`) `createAuthRoutes`
refuses `mode: "none"` and open signup outright — see `signup` above.

## Encrypting your own data

An unlocked session gives your code a `VaultHandle`, never the DEK:

```ts
const requireVault = createRequireVault(sessionCache); // replies 423 while locked

app.post("/notes", async (request, reply) => {
  const unlocked = requireVault(request, reply);
  if (!unlocked) return;

  const notes = unlocked.vault.scope<"note.title" | "note.body">("notes");
  await db.insert(note).values({
    userId: unlocked.userId,
    title: notes.encryptString("note.title", body.title),
    body: notes.encryptString("note.body", body.body),
    titleIndex: notes.blindIndex("note.title", normalize(body.title)), // exact-match lookups
  });
});
```

- **Scopes** (`vault.scope("notes")`) get their own encryption key and
  blind-index key, both derived from the user's DEK with HKDF
  (`vault-service:scope:<name>:enc:v1` / `:blind-index:v1`). One scope
  can't decrypt or link another's data. Give each feature its own scope,
  and hand a feature only its scope, not the whole handle.
- **Contexts** (`"note.body"`) say where a value lives. The context is
  authenticated with the value, so a ciphertext copied into another
  column won't decrypt, and blind indexes for the same value in two
  contexts are unrelated. The type parameter turns a mistyped context
  into a compile error. Use `<table>.<column>`; row ids usually aren't
  known before insert.
- **Format:** `0x01 || iv (12) || ciphertext || authTag (16)`,
  AES-256-GCM, with associated data `0x01 || context`. The leading
  version byte lets a later format sit alongside this one.
- **`vault.legacy`** reads and writes data from before scopes: the old
  unversioned layout under the raw DEK, and blind indexes under
  `LEGACY_BLIND_INDEX_INFO`. It exists so Ebba's existing rows keep
  working. Don't use it for new data. Each scope decides its own format.
  The format is never guessed from the bytes, because a legacy value's
  first byte is random and is `0x01` one time in 256.
- **Background processes** have two options:
  - `createVaultWorkerClient`: encrypt/decrypt over HTTP in the legacy
    scope.
  - `createRemoteVault({ baseUrl, secret, scopes })`: fetches *named
    scopes'* keys from `/internal/scope-keys`, caches them briefly, and
    then gives the process a normal synchronous `VaultHandle`. That's what
    `@hakeee/module-host` worker processes use. Give each worker a
    per-scope secret (`createInternalRoutes({ scopeSecrets: { journal:
    "..." } })`) and it can fetch only those scopes. The DEK and the
    legacy scope never leave the API process (`legacy` throws on a remote
    handle).

All of this is about keeping well-behaved features apart. It isn't a
sandbox: code in the same process could still reach the session cache.
A feature you don't trust has to run in its own process, the way the
worker does.

### Sealed boxes

Some data arrives when the vault can't take it: a thought written on a
phone that's offline, or while the vault is locked. A scope can receive
it anyway, without it ever being readable on the way:

```ts
// unlocked, once: publish the scope's public key (not secret) where devices can fetch it
const publicKey = await call.vault.sealPublicKey();
// anywhere, no secrets needed (browser-safe: no Node APIs)
import { seal } from "@hakeee/vault-service/seal";
const box = await seal(publicKey, "capture.entry", JSON.stringify(entry));
// unlocked, later
const text = await call.vault.unsealString("capture.entry", box);
```

- HPKE (RFC 9180) base mode via `@hpke/core`: DHKEM(X25519, HKDF-SHA256),
  HKDF-SHA256, AES-256-GCM. Format `0x01 || enc (32) || ciphertext`; the
  context is authenticated like an envelope's.
- The key pair is **derived** from the DEK per scope
  (`vault-service:scope:<name>:seal:v1`), never stored: it's the same for
  the vault's whole life, each scope has its own, and erasing the vault's
  wrapped keys makes every sealed box unopenable too.
- Workers using `createRemoteVault` get the scope's seal seed with its
  other keys, so they can open boxes too. Keys from an older API process
  have none; `unseal` then says so.
- Whoever can write the database could swap a published public key for
  their own, for boxes sealed after that. Devices may pin the key they first
  saw. CRYPTOGRAPHY.md has the inventory entry.

## Logged in but locked

Login and unlock are separate, so an app can show some things after
login and the rest after unlock:

- `createRequireCaller({ db, mode, noneMode })` is a request gate like
  `createRequireVault`, but needs only a login. It returns `{ userId,
  sessionId }`, or replies 401 itself. The session id exists from login
  onward, and the vault unlocks under that same id. Anything served
  through it is readable by whoever holds the cookie, so never return
  vault-encrypted data from it.
- `sessionCache.getVault(sessionId)` restarts the idle timeout, so use it
  only for what the person does. `sessionCache.peekVault(sessionId)` gives
  the same vault without restarting it, for background work: jobs,
  schedules, socket heartbeats. module-host's `vaultFor` takes `peekVault`.
- `sessionCache.onChange(listener)` reports `{ sessionId, userId,
  unlocked }` on every unlock, lock, logout and idle timeout. An idle
  timeout is noticed on the next read or sweep, so up to a minute late.
  module-host uses it to tell open tabs right away.
- Lock with `POST /vault/lock` (`useLockVault`). It keeps the login. In
  React, `useRefreshVaultState()` re-checks both states, e.g. when a
  socket reports a lock.
- Logging in starts a fresh session id, so a vault left unlocked by an
  earlier login in the same browser doesn't carry over.

## Accounts and signup

- `createAuthRoutes({ signup: "closed" })`: only the very first account
  signs itself up (it becomes the owner). After that, `single` mode logins
  for unknown emails get the same 401 as a wrong password, and new OIDC
  identities get a 403, unless an invite or (when `linkByEmail` allows) a
  verified email ties them to an existing account. Default `"open"` keeps
  the old behavior.
- With open signup, `/auth/status` says `signup: "open"`, and `/auth/login`
  takes `create: true` with a `name` (a sign-up form) or `create: false`
  (a login form: a mistyped email then makes no account).
- `bootstrapEmail` (with closed signup): on an empty database only this
  email (any case) can create the first account; OIDC also needs the IdP's
  `email_verified`. A single-mode login can't prove it owns the email, so
  keep the server private until that account exists.
- Guessing limits (`loginLimits`, 15-minute window): `perAccountIp` 10
  failed logins for one account from one address, `perAccount` 100 from
  everywhere, `perIp` 50 per address; then a 429 with `Retry-After`. A
  success clears only that address's count. Addresses count per IPv4
  address or IPv6 /64 (`ipBucket`), since one machine usually has a whole
  /64. Unknown accounts get a dummy Argon2 check, so timing doesn't reveal
  which emails exist.
- Known devices: a full password login sets a signed, long-lived
  `known_device` cookie (180 days, HttpOnly, SameSite=Strict). A login
  that brings one for its own account skips `perAccount` and `perIp` and
  gets its own budget of `perAccountIp` failures, so someone guessing from
  many addresses locks out strangers, not the owner's browsers. It proves
  nothing by itself. `deviceCookie: { key?, secure? }`: the key defaults
  to one derived from the MFA key (random per process without MFA, so
  devices are forgotten on restart); `secure` defaults to the request
  being HTTPS. Needs `@fastify/cookie`, which secure-session registers.
- API tokens: `POST/GET /auth/api-tokens`, `DELETE /auth/api-tokens/:id` manage the
  logged-in account's personal access tokens (shown once, stored hashed, expirable,
  revocable). Minting re-asks for the login password when the account has one (a
  bare cookie can't mint a lasting credential), and every rotation — password
  change or reset, admin password/MFA reset, disable, revoke-everywhere — revokes
  all of the account's tokens. Service accounts are machine principals (`accounts.create({ service:
  true })`, no password, no vault) whose only login is a token; module-host IAM's
  `createServiceUser`/`revokeApiToken` administer them with roles. Authenticate
  token callers with `createRequireApiTokenCaller(db)` composed into the host's
  `requireCaller` (falls through to the cookie caller without a Bearer header):
  IAM roles apply, but with no vault session only `vault: false` operations run.
- Cross-site guard (`webOrigins` on `createAuthRoutes`/`createVaultRoutes`, or
  `origins` on `createRequireAuth`): state-changing requests whose `Origin` is
  present and not yours are refused 403 before anything runs — the reason the
  session cookie can be `SameSite=Lax`. Requests without an `Origin`
  (non-browser clients) pass. Configure it, or mount module-host's kit
  `hardenApp` app-wide (same check, plus response headers); in production
  `productionProblems` requires knowing `WEB_ORIGIN` — but only if your app
  calls it and aborts on problems, so pass the origins here explicitly.
- Passkey login (`passkeyLogin: { webauthn }`, `single` mode): a browser
  with a valid `known_device` cookie (a password or passkey login renews
  it) is greeted by name on the login page, and one passkey tap logs in.
  The cookie only picks the account; one of that account's passkeys, with
  user verification (`userVerification: "required"`, PIN or fingerprint),
  is the login, and counts as the second factor, so no password and no
  two-step login follow. A vault passkey also unlocks the vault in the same
  tap (its PRF output comes along; needs `sessionCache`); a login passkey
  (`mfa`) only logs in. Routes: `GET /auth/remembered`
  (`{remembered: false}` or `{remembered: true, name, passkey}`; nothing
  for disabled accounts), `POST /auth/passkey/options` (5 minutes, one try),
  `POST /auth/passkey` (`{status: "logged_in", unlocked}`), and
  `POST /auth/forget` ("Not you?": clears the cookie). Failures count
  against the device's `perAccountIp` budget and are audited as
  `login.passkey`. React: `useRememberedAccount`, `usePasskeyLogin`
  (`loginWithPasskey`), `useForgetAccount`; ui's `LoginScreen` uses them.
  A browser without the cookie (a new device, or after "Not you?") logs in
  with the password as before.
- Auth and vault routes answer unexpected errors with a bare
  `{"error":"internal error"}` 500 (details in the log). A failed OIDC
  code exchange is a 400 "login failed; please try again".
- `createAccountStore(db)` (`list`, `create`) is for apps that create
  accounts themselves, e.g. module-host's IAM. It sets a login password
  only. The person picks their own vault passphrase on first unlock.
- `onLogin(event)` runs after every login with `{ userId, created,
  provider, claims? }`. OIDC logins include the ID token's claims, e.g.
  for mapping IdP roles.
- `POST /auth/password` (`useChangeLoginPassword`) changes your own login
  password, checking the current one. It's separate from the vault
  passphrase. Wrong current passwords count per account (10, then blocks
  that double each time, up to a day), shared with the password checks on
  the MFA routes, so a stolen cookie can't be used to guess the password.
  A session that's ended (disabled, logged out) can't use it. Afterwards
  every other login of the account ends, including copies of this
  session's cookie from before, and their vaults lock.
- Email links (`emailTokens: { deliver, …Minutes }`, single mode): one-time,
  hashed, expiring tokens delivered by the app — password reset
  (`/auth/password-reset/*`), email verification and change (`/auth/email/*`),
  and passwordless sign-in (`/auth/email-login/*`, 15 minutes by default; the
  portal pattern generalised). A sign-in link stands in for the password only:
  it lands on a locked vault, and a second factor is still asked for when the
  account has (or must have) one. Requests always answer the same, so they
  reveal nothing about which emails have accounts.
- `onAudit(event)` (on `createAuthRoutes` and `createVaultRoutes`) hears
  about everything at the door, for an audit trail: finished logins,
  password-step failures (with the typed email, also for unknown
  accounts), blocks, refused (disabled) accounts, second-factor failures,
  logouts, password and passphrase changes, factors and unlock methods
  added or removed, unlocks and failed unlocks, invite misses, refused
  OIDC logins. `{ action, outcome, userId?, email?, ip, detail? }`
  (`AuthAuditEvent`); storing them is the app's job. A throwing handler is
  logged and changes nothing.
- Password policy (`passwordPolicy: { minLength?, breached? }` on
  `createAuthRoutes`, `createVaultRoutes` and `createAccountStore`): a configurable
  minimum (default 8) plus a breached-password check — a built-in top list of common
  passwords, and an app-supplied checker (e.g. HaveIBeenPwned k-anonymity) run in
  addition to it. It applies whenever a password or passphrase is set (signup,
  invite accept, changes, resets, first vault unlock); existing shorter ones keep
  logging in. Login hashes are made with explicit Argon2id parameters
  (`PASSWORD_HASH_PARAMS`) and upgraded to them at the next successful login when
  they were made weaker (`needsRehash`).
- Logins match the email in any case. Accounts made without a name are
  named after the email's local part (`nameFromEmail`), OIDC ones after the
  IdP's `name` claim; `accounts.setDisplayName(userId, name)` renames.
- `onSecurityEvent(event)` hears about `password-changed`, `factor-added`,
  `factor-removed`, `recovery-codes-replaced` and `mfa-blocked` (too many
  wrong codes: someone may have the password), with `{ userId, kind,
  factor? }`, e.g. to email the person. It runs after the change; a
  failure is only logged. On the auth routes it also reports `new-device`
  (a login from an ip + browser the account hadn't logged in from before,
  with `{ ip, userAgent }`; a first login doesn't count), and
  `createVaultRoutes` takes its own `onSecurityEvent` for
  `unlock-method-added` / `unlock-method-removed` (with `{ method }`) and
  `passphrase-changed` — so apps get login alerts without wiring `onAudit`.

## Invites

- `accounts.invite({ email, displayName, idpInvite? })` makes an account
  with no login yet and returns a one-time link `token` (7 days by
  default, `inviteDays`; only its sha256 is stored). The app emails the
  link. `reinvite(userId)` issues a new one (the old stops working),
  `revokeInvite(userId)` cancels it, `list()` shows each account's
  `invite` state (pending / expired / accepted / revoked) and `login`.
- Routes: `GET /auth/invites/:token` (who it's for, for the invite page).
  Single mode: `POST /auth/invites/:token/accept { password }` sets the
  login password and continues like a login (two-step setup when
  required). OIDC: `GET /auth/invites/:token/start` remembers the invite
  and redirects to the IdP; the callback ties that login to the invited
  account whatever email the IdP reports. Misses are limited per address.
- **Provisioning** (`createAccountStore(db, { provisioner })`): inviting
  in OIDC mode also creates the person at the IdP and stores their
  subject, so their first login matches directly. `idpInvite` asks the
  IdP to email them how to set up their sign-in. Erasure removes them at
  the IdP too (best effort, reported as `idp`). `createZitadelProvisioner
  ({ issuerUrl, token, organizationId?, projectId? })` uses ZITADEL's v2 user API with
  a service user's personal access token (`user.write`).
- **Roles at the IdP**: `accounts.setIdpRoles(userId, roles)` replaces the
  person's role keys at the IdP (`provisioner.setRoles`). ZITADEL: with
  `projectId` (and `organizationId`, the project's owner), it creates or
  updates their authorization on that project (AuthorizationService v2,
  `user.grant.write` and `user.grant.read`). module-host IAM uses it so
  roles picked in the admin UI are granted there.

## OIDC rules

- Several providers per install: `oidc` may be an array of configs (each with an
  optional `id`/`label`). `GET /auth/oidc/providers` lists them,
  `/auth/oidc/login?provider=<id>` (and invite starts) pick one — default the
  first — and the callback runs against the provider the login started with.
  Per-org issuers are not a thing; identity rows already key on issuer+subject.
- Logout lifecycle: a provider with `endSession: true` makes `POST /auth/logout`
  also return the IdP's end-session URL (RP-initiated logout, built from the
  login's ID token, kept in the encrypted session cookie) — send the browser
  there. `POST /auth/oidc/backchannel-logout` accepts the IdP's signed logout
  token (signature/audience/expiry/event verified against the issuer's JWKS,
  `verifyLogoutToken`); a valid one ends every local login and token of that
  person immediately, an invalid one gets 400 `invalid_logout_token`.
- The app's `isAuthorizedClaims` runs on **every** login, so taking the
  role away at the IdP locks the person out here.
- `oidcRequireMfa`: `true` refuses ID tokens whose `amr` doesn't list
  `"mfa"` (`amrShowsMfa`); a function decides from the claims itself.
- `linkByEmail` (default true): whether a verified email may link to an
  existing account with no identity at that IdP. A function keeps some
  accounts out (e.g. root); `false` means people only join by invite. An
  account never gets a second login at the same IdP, and an email match
  that can't be linked is refused rather than duplicated.
- A refused login sends a browser (`Accept: text/html`) back to
  `postLoginRedirectUrl` with `?login_error=<code>` (`OidcLoginError`:
  `failed`, `not-authorized`, `mfa-required`, `invite-invalid`,
  `identity-taken`, `use-invite`, `signup-closed`, `disabled`); other
  clients get the JSON error and status. Only codes travel in the URL, so a
  crafted link can't put words on the login screen.

## Two-step login (MFA)

For `single` mode. Pass `mfa` to `createAuthRoutes`:
`{ key, issuer, webauthn, required?, maxFailures? }`.

- `key`: 32 bytes (`openssl rand -hex 32`), encrypts TOTP secrets and
  keys the recovery code hashes (HMAC, `h1:` prefix; codes stored as plain
  sha256 before this keep working until replaced). Losing it means
  everyone sets up their authenticator again. Rotating it: set the new key
  as `key` and the old one in `previousKeys` — TOTP secrets re-encrypt under
  the new key at their next successful verification, recovery codes made
  under the old key keep working until spent or replaced, then drop the old
  key from the list. (The known-device cookie key derives from `key`, so
  rotation also forgets remembered browsers.)
- Factors (table `user_mfa_factor`, not the vault, because login comes
  before unlock): **authenticator apps** (TOTP, RFC 6238; each code works
  once), **login passkeys** (WebAuthn without PRF, so password managers
  like Bitwarden work, unlike vault passkeys) and **10 recovery codes**
  (stored hashed, each works once). The first authenticator or passkey
  comes with recovery codes, shown once.
- After the password, someone with a factor (or for whom `required(userId)`
  — or the conditional `requiredWhen(ctx)`, judged on `{ ip, userAgent,
  knownDevice, seenBefore, previousLoginAt, created }` — says yes) gets
  `{status: "mfa_required", factors}` or
  `{status: "mfa_setup_required"}` instead of a login. The session is then
  half logged in (`mfaUserId`, no `authUserId`) for 10 minutes: requireAuth
  and the vault routes see nobody, and `/auth/status` says
  `mfa: "verify" | "setup"`. Starting a second step ends any earlier login
  on that session.
- Routes under `/auth/mfa`: `GET /` (stage, required, factors),
  `POST /verify/totp | /verify/recovery | /verify/passkey/options |
  /verify/passkey`, `POST /totp/setup` then `/totp/confirm`,
  `POST /passkey/options` then `/passkey`, `POST /recovery` (new codes),
  `POST /remove`. Once fully logged in, adding, removing and new codes need
  the login password again (`password` in the body), so a stolen cookie
  can't change factors. The last factor can't be removed while two-step
  login is required. Wrong codes count per account and browser (a known
  device has its own count): 10, then a 15-minute block, and each next
  block twice as long, up to a day, until a day passes without one. Wrong
  passwords on these routes count with `POST /auth/password`'s.
- Accounts: `resetMfa(userId)` removes every factor and ends the person's
  sessions (lost phone); `list()` says who has `mfa`; `erase` removes
  factors too. `createMfaStore(db, key)` is exported for server-side tools.
- React (`@hakeee/vault-service-react`): `useLogin` returns the
  `LoginResult`; `useVaultGate` reports `login-required` with `mfa` set
  mid-login; hooks `useMfaStatus`, `useVerifyTotp`, `useVerifyRecoveryCode`,
  `useVerifyLoginPasskey`, `useStartTotpSetup`, `useConfirmTotp`,
  `useRegisterLoginPasskey`, `useNewRecoveryCodes`, `useRemoveMfaFactor`.

## Disabling accounts and ending sessions

- Pass the db to `createRequireAuth(mode, { db })`. Every request then
  checks `user.disabled_at` and `user.sessions_valid_after` against the
  session's login time. Session cookies are stateless, so this is how
  "disable" and "log out everywhere" take effect immediately: the cookie
  is still valid, but the session no longer counts. Logging out lists the
  session id in `revoked_session`, so a copy of the cookie is logged out
  too, and no login lasts longer than `MAX_SESSION_AGE_MS` (7 days; the
  cookie itself expires after a day), which is how long those rows are
  kept. `/auth/status` and `createRequireCaller` check the same thing. Disabled accounts get a 403
  "account disabled" at login, after the password check, so this doesn't
  reveal which accounts exist.
- `createAccountStore(db, { sessionCache })` adds `disable`, `enable`,
  `revokeSessions` and `resetPassword` (login password only; it ends the
  person's sessions too). With the cache, the person's unlocked vaults lock
  right away too. Accepting an invite (which sets a password) also ends
  earlier logins, and a link can only be used once even by racing requests.
- `erase(userId, { displayName? })` is GDPR erasure for a **disabled**
  account: the `user` row stays (so the app's foreign keys and history
  resolve) with its name and email replaced, and every login identity and
  vault unlock method is deleted. Deleting the unlock methods destroys the
  wrapped keys, so anything encrypted with that vault is unreadable for
  good. The old email is free again.
- Self-service routes take an optional `authorize(caller, action)` on
  `createAuthRoutes` and `createVaultRoutes`, for `SELF_SERVICE_ACTIONS`
  (`vault:registerPasskey`, `vault:setRecoveryKey`, `vault:changePassphrase`,
  `auth:changePassword`). Returning false gives a 403. Lock and logout are
  never checked.

## Known limits (documented, deliberate)

- **`none` mode is development-only.** One implicit user, no login at all —
  fine on a laptop, a hole on the internet. module-host's kit
  `productionProblems` lists `AUTH_MODE=none` among production problems —
  call it at boot and abort on any problem (it only returns the list; it
  does not enforce by itself, and it reads env names, not your constructed
  config). Don't expose a `none`-mode server beyond your own machine.
- **Vault-unlock throttling is per account, not per IP** (10 failures per
  15 minutes, shared by passphrase, passkey and recovery-key attempts).
  Unlocking first needs a live login, and logins are already throttled per
  account and per IP (`loginLimits`); a per-IP unlock budget would mostly
  punish shared NAT addresses (offices, carriers) for one person's typos.
- **One process per database.** Logins, attempt counters and IAM caches work
  from the database, but unlocked vaults (DEKs) live in one process's memory:
  a restart locks every vault (by design — that's the vault's promise), and a
  second replica sharing the SQLite file would not see each other's unlocks.
  The target is a single self-hosted server; say so loudly rather than
  discovering it.
- **Root is a singleton** (module-host IAM): exactly one account is always
  allowed everything, can't be disabled, erased or re-roled through the API,
  and its second factor can only be reset on the server. Further admins get
  the `AdministratorAccess` role — plenty of power, still deny-able, still
  not root. See module-host's DESIGN.md.

## Database

This package owns the `user`, `user_identity` and `vault_unlock_method`
tables: their Drizzle definitions (`src/schema.ts`) **and** their
migrations (`packages/server/migrations`). Your app shares the same
SQLite database and owns everything else in it.

**In a consuming app:**

- Call `migrateVaultService(db)` on every boot, before your own
  migrations. Your tables reference `user.id`, so ours come first. It is
  a no-op when nothing is pending. It records its history in
  `__vault_service_migrations`, kept apart from your
  `__drizzle_migrations`, so the two histories never skip each other's
  entries.
- Import `user` from this package for `.references(() => user.id)`, but
  **don't export these three tables from the schema file drizzle-kit
  reads**. drizzle-kit generates migrations for every table it sees
  exported, and these are already migrated here. You can still pass them
  to `drizzle(sqlite, { schema: { ...yours, user, userIdentity,
  vaultUnlockMethod } })` for typed queries.
- Upgrading is just bumping the dependency. New migrations apply on the
  next boot.
- Adopting an existing database is safe. The baseline (`0000_baseline`)
  is `IF NOT EXISTS` throughout, so a database that already had these
  tables (Ebba, from before this package owned them) just gets its
  tracking row. Your own old migrations that created these tables must
  then be stripped, or fresh installs would create them twice. See
  Ebba's `packages/db/migrations/0000` and `0004` for how that was done.

**Changing the schema (in this repo):**

1. Edit `src/schema.ts`, then run `pnpm --filter @hakeee/vault-service
   generate`. `src/migrate.test.ts` fails if you forget: it compares a
   migrated database against `schema.ts` column by column.
2. Never edit or delete a migration that has shipped. Databases that
   already applied it won't re-run it, so an edit silently forks
   consumers' schemas.
3. Keep changes additive: new nullable columns, new tables, new
   indexes. Every consumer has foreign keys pointing at `user`, and a
   drizzle-kit "table rebuild" migration (what you get for changing a
   column's type or constraints in SQLite) drops and recreates the
   table underneath them. If a change truly needs that, it's a major
   version bump, with upgrade notes.
4. Migrations run inside one transaction per `migrateVaultService` call.
   Don't put `PRAGMA` statements in them; they're no-ops inside a
   transaction.

## License

MIT, see [LICENSE](./LICENSE).

## What agents need to know

users, login, sessions, per-user vault (server); sealed boxes: each scope's public key (`sealPublicKey`, derived, never stored) lets anyone seal what only that scope opens unlocked (`unseal`); `./seal` is the browser-safe sealing half (HPKE over WebCrypto), CRYPTOGRAPHY.md

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)
