# Auth model: review and roadmap

Reviewed 2026-12-11. The verdict: the core model is strong — login, second factor and
vault unlock as three separate gates is the right shape, and the crypto (Argon2id,
AES-256-GCM, HKDF scopes) is not where the gaps are. The gaps are lifecycle (password
reset, email proof, session visibility), enterprise breadth (identities, tokens,
step-up) and the single-process assumption in several in-memory stores.

**Plan:** address everything below eventually, in the priority order given. The
"P2" and "kept absent" sections record deliberate decisions and trade-offs, not
oversights. When an item lands, move it to `ROADMAP.md`'s history and trim it here.

## What the model is today

Identity lives in `@hakeee/vault-service`; authorization in module-host's built-in IAM
(`packages/module-host/src/iam`); orgs and the client portal are modules
(`modules/orgs`, `modules/portal`). The app supplies the session-cookie plugin, the
mail delivery for invites/security events, and the WebAuthn RP config.

- **Modes:** `none` (implicit dev user), `single` (email + password), `oidc` (one
  IdP) — `src/auth/mode.ts`.
- **Local accounts:** Argon2id hashes, open vs. closed signup with a bootstrap-email
  first-owner rule, a dummy-hash check so unknown emails cost the same time,
  case-insensitive email login. Brute-force limits per account/IP (IPv6 per /64)/known
  device, with escalating blocks shared between password-change and MFA routes. A
  signed 180-day `known_device` cookie isolates lockouts per browser and enables
  passkey login. Admin-created accounts get one-time invite links (sha256-stored, 7
  days, atomic accept); disable/enable, session revocation, password reset and GDPR
  erasure (which destroys wrapped keys) are on the account store (`src/accounts.ts`).
- **OIDC:** authorization-code + PKCE + state/nonce. The app's `isAuthorizedClaims`
  runs on *every* login, so revoking a role at the IdP locks the person out at next
  login. Resolution order: known identity → invite → verified-email link
  (`linkByEmail`) → create, refusing duplicates (`src/auth/accountResolution.ts`).
  `oidcRequireMfa` checks `amr` for `"mfa"`. Zitadel provisioning (`createUser`,
  `sendInvite`, `setRoles`, `removeUser`) sits behind the generic
  `IdentityProvisioner` (`src/provisioning/`).
- **MFA (single mode only; OIDC delegates to the IdP):** TOTP with per-step replay
  protection, login passkeys without PRF (password managers work), 10 HMAC-hashed
  recovery codes. A 10-minute half-logged-in session carries the second step;
  `required(userId)` can force setup at login; changing factors requires re-typing the
  password; an admin can reset MFA but not root's or their own.
- **Vault unlock (separate from login):** a per-user DEK wrapped by passphrase
  (Argon2id, params stored per row), passkey PRF, or recovery key. First unlock
  creates the vault; locking keeps the login. One-tap passkey login on a remembered
  browser counts user verification as the second factor, and a *vault* passkey
  unlocks in the same tap. Per-module scoped keys (HKDF enc + blind-index) with
  context-bound envelopes keep features apart; workers fetch named scopes with
  per-scope secrets and never see the DEK or the legacy scope (`src/crypto/scope.ts`,
  `src/routes/internal.ts`).
- **Sessions:** a stateless encrypted cookie (the app registers
  `@fastify/secure-session`), session-id rotation at login, a 7-day hard cap in
  `src/accountStatus.ts`, a `revoked_session` list so a copied cookie dies at logout,
  and `sessions_valid_after` for "log out everywhere", checked per request when a db
  is passed.
- **IAM (module-host):** AWS-flavoured policies — `{effect, actions, notActions, kind,
  resources, conditions}`, wildcards, deny beats allow, record-level checks via
  `ctx.can(...)`, only `${user.id}`/`${org.id}` variables. Managed policies plus
  starter `admin`/`member` roles, a singleton root, per-org roles over global ones,
  OIDC role mapping at login (and pushing roles back to the IdP). Enforced by the host
  on every operation, job and internal call; IAM changes need an unlocked vault, so a
  stolen cookie alone can't grant itself access; self-service actions are deny-only.
- **Around it:** org memberships with divisions and active dates; a DB-backed
  magic-link portal for non-user clients (15-minute one-time link, 7-day session,
  revocable); audit hooks (`onAudit`, `onOperation`, the `audit` module); and
  `productionProblems()` refusing prod starts with weak settings (mandatory MFA
  unless the app passes `mfaOptional`, `linkByEmail` off, HTTPS origins) in
  `packages/module-host/src/kit`.

## How separated is vault-service auth from the rest of the platform?

Very — one-way and app-wired, in both directions of travel:

- **vault-service depends on nothing platform.** Its only deps are crypto/OIDC
  libraries; peers are fastify, secure-session and drizzle. No file in its `src/`
  imports module-host (only comments mention it). It runs standalone (Ebba did
  before module-host existed) and headless: routes + hooks, no UI assumptions.
- **module-host depends on vault-service for types only.** It peer-depends on
  `@hakeee/vault-service` and imports `VaultHandle`/`VaultScope` types (the
  `scope()` contract) — never its route factories or account logic. Tests import
  its crypto helpers as fixtures. Without IAM installed, the host's `authorize`
  is simply absent and everything is allowed (Ebba-style apps).
- **Composition is the app's wiring, checked structurally by TS at that site:**
  `createRequireVault`/`createRequireCaller` return `{userId, sessionId, vault?,
  auth?}`, satisfying the host's `Caller`/`UnlockedRequest`; `sessionCache.onChange`
  feeds `vaultEvents`; the account store is handed to IAM as its `IamAccounts`
  interface, its `onLogin` event mirrored structurally as `IamLoginEvent`.
  Shared shapes that exist twice on purpose — `AuthFacts`/`CallerAuthFacts`,
  `AuthAuditEvent` in the audit module, `SELF_SERVICE_ACTIONS` strings passed as
  `extraActions` — are the seams; drift is caught where they're wired, and they
  keep either package usable without the other.
- **The database is the one deliberate coupling:** one SQLite file, vault-service
  owns the `user*` tables and their migrations, other packages redeclare `user`
  only to satisfy foreign keys. The session cookie's keys (`authUserId`, `id`,
  `authMfa`, …) are vault-service's alone; the host only ever sees the opaque
  session id.
- **The one place everything meets is `@hakeee/ui/auth`** (`PlatformApp`, the
  screens): it composes vault-service-react, module-host and IAM for apps that
  want the ready-made UI. Nothing in the core packages needs it — it exists so
  any UI can be built on the headless pieces, or not built at all.

## P0 — missing lifecycle basics

1. **Self-service password reset, email verification and email change.** — *done.*
   `POST /auth/password-reset/{request,confirm}` (enumeration-safe, rate-limited),
   `POST /auth/email/verification/{request,confirm}` and
   `POST /auth/email/change/{request,confirm}` (reauth-gated; the link goes to the
   new address) over the `user_email_token` table (`src/emailTokens.ts`), enabled by
   `emailTokens: { deliver }` in `createAuthRoutes` — the app builds the link, so
   any UI works. Signup offers a verification link; OIDC accounts created with a
   verified claim start verified. A reset changes the *login* password only and says
   so — vault passphrase recovery stays the recovery key's job. Headless hooks in
   vault-service-react; screens in `@hakeee/ui/auth` (`PlatformApp` routes
   `…/reset-password|verify-email|change-email/<token>`).
2. **Session/device management.** — *done (DB-backed, as decided).* The
   `user_session` table (`src/sessions.ts`) is the source of truth for a login's
   existence, age and revocation: rows are created at every completed login
   (the cookie's session id + IP/UA), checked in `sessionStatus` (revoked/expired
   ends the session; pre-row cookies keep the legacy stateless checks, and the
   cookie's login time still decides "log out everywhere" so a copied cookie dies
   at a password change), and revoked by logout, rotation, disable, reset and
   `endOtherSessions`. `GET /auth/sessions`, `DELETE /auth/sessions/:id` and
   `POST /auth/sessions/revoke-others` expose them; hooks in vault-service-react
   (`useSessions`/`useRevokeSession`/`useRevokeOtherSessions`) and a Sessions card
   on `@hakeee/ui`'s Security page. The known-device cookie still can't be revoked
   server-side — "Not you?" clears it per browser.
3. **Usernameless passkey login.** — *done.* `POST /auth/passkey/discoverable[/options]`
   (`passkeyLogin` config): no account is picked and no known-device cookie is
   consulted; the assertion's credential id is resolved across vault and login
   passkeys (`passkeyOwner`), user verification is required, failures are limited
   per IP, and completing the login issues a known-device cookie like any other.
   Because the credential isn't known beforehand no PRF salts can be evaluated, so
   this logs in without unlocking (the usual unlock step follows). Hook
   `useDiscoverablePasskeyLogin` + the login page's "Log in with a passkey instead"
   button. Conditional (autofill) mediation isn't triggered automatically.
4. **Step-up / fresh auth expressible in policy.** — *done (policy conditions, as
   decided).* IAM statements gain `when: { mfa?, emailVerified?, authWithinMinutes? }`
   (`packages/module-host/src/iam/policy.ts`): the statement applies only while the
   caller's stamped facts match — unstamped facts never match (fail-closed allows;
   a `when` deny bites only while stale, e.g. deny writes older than 15 minutes).
   Facts ride on `Caller.auth` (`authenticatedAt`, `mfa`, `emailVerified`), stamped
   by vault-service's `requireCaller`/`requireVault` from the session row + account
   + a second-factor marker set at login (MFA verify, passkey login, OIDC `amr`),
   carried across the internal channel and captured into job rows at enqueue.
   `myAccess` returns the facts so browser `useCan` agrees with the server. Root
   stays exempt. IP/device conditions remain out — device identity beyond the
   known-device cookie isn't a server-side fact yet.
5. **Stronger password policy.** — *done (pluggable checker + built-in list, as
   decided).* `passwordPolicy: { minLength?, breached? }` on the auth routes, vault
   routes and account store (`src/auth/passwordPolicy.ts`): configurable minimum
   (default 8), a built-in common-password list, and an app checker (e.g. HIBP
   k-anonymity) run in addition. Applies wherever a secret is set; refused attempts
   don't burn invite/reset links. Login hashes now use explicit Argon2id parameters
   (`PASSWORD_HASH_PARAMS`, matching the vault KDF defaults) and are upgraded at the
   next successful login when made weaker (`needsRehash`, PHC params compared).
   Per-org minimums aren't a thing (policy is app-level config, like the rest of
   auth); an orgs-aware app can still supply a `breached` checker that varies.
6. **CSRF protection independent of opt-in wiring.** — *done.* `crossSiteGuard`
   (`src/requireAuth.ts`, same semantics as the kit's `hardenApp` check) is built
   into `createRequireAuth({ origins })` and the auth/vault routes' `webOrigins`
   option: non-safe requests with a foreign `Origin` are refused before anything
   runs, so the login endpoints are covered even when the app forgets the kit.
   Caveat recorded 2026-12-12: "opt-in" still applies per route factory — an app
   that passes no `webOrigins` gets no guard (round-2 audit tracked item 11).

## P1 — breadth

7. **API keys / service accounts / personal access tokens.** — *done (dedicated
   service users, as decided).* `user_api_token` (hashed, expirable, revocable,
   `last_used_at`) authenticates as a real user row: people get PATs via
   `POST/GET/DELETE /auth/api-tokens` (deny-able self-service `auth:createApiToken`),
   machines get service accounts (`is_service_account`, no password/vault/login)
   administered by IAM's `createServiceUser`/`revokeApiToken` with ordinary roles.
   `createRequireApiTokenCaller(db)` composes into the host's `requireCaller`
   (falling through to the cookie caller with no Bearer header). Token callers have
   no vault session, so they reach `vault: false` operations only — module data
   encrypted under humans' vaults is not theirs to read, by construction. The
   internal worker secret stays for process plumbing (`src/routes/internal.ts`);
   per-caller audit is via IAM's `onOperation` like any call.
8. **OIDC breadth and lifecycle.** — *done as: per-install provider list + both
   logout channels.* `oidc` accepts an array (back-compatible single object);
   providers are listed at `GET /auth/oidc/providers`, chosen with
   `?provider=<id>` on login/invite starts, and the callback runs against the
   session's provider. `endSession: true` per provider gives RP-initiated logout
   (`POST /auth/logout` returns the end-session URL; the ID token is kept in the
   encrypted session cookie for `id_token_hint`), and
   `POST /auth/oidc/backchannel-logout` verifies the IdP's logout token
   (`src/auth/logoutToken.ts`: RS256/ES256 vs the issuer JWKS, aud/exp/event)
   and ends that person's logins and tokens at once. Still open, deliberately
   deferred until an app needs it: per-org issuers, SAML, `acr_values`/`max_age`
   step-up at the IdP (policy `when` covers the local side), and provisioner
   adapters beyond Zitadel / incoming SCIM. Group sync beyond the Zitadel claim
   shape remains custom `rolesFromClaims`.
9. **Single-process stores.** — *done for the counters and the IAM cache; the
   vault itself stays single-process by design.* Attempt limiters are DB-backed
   (`auth_attempt_bucket`, `createDbAttemptLimiter`): brute-force counts and
   escalating blocks survive a restart, and several processes sharing the
   database throttle together. IAM's resolved-statements cache now expires
   (`statementsCacheMs`, default 30s; local commands still clear it instantly),
   so another process's role edits land without a restart. What remains
   in-memory, deliberately: the DEK cache (a restart locks every vault — that's
   the vault's nature; item 2's DB session registry already makes *logins*
   replica-safe) and the known-device key (random per process without an MFA
   key; remembered devices are a convenience, not a security boundary).
10. **Time-bound access.** — *done as assignment expiry.* `iam_user_role` and
    `iam_org_role` carry `until` (module-host migration `0002_role_until`):
    `setUserRoles`/`setOrgRoles`/`createUser`/`createServiceUser` accept an
    optional ISO `until`, and expired assignments simply stop contributing
    statements (the query filters them; the statements cache may lag expiry by
    up to its TTL). A past `until` is refused. Time-bound roles are manual
    only — the IdP can't expire them, so they aren't pushed there. The Users
    page shows expiries on role badges and offers a "Roles until" picker when
    managing a user. Policy-level temporal conditions remain out — item 4's
    `when` covers the caller's side; assignment expiry covers the grant's.
11. **Richer security notifications.** — *done.* `onSecurityEvent` gains
    `new-device` (a completed login from an ip + user-agent the account has no
    recorded login from, via the session registry's `deviceHistory`; first-ever
    logins and known devices stay silent) and the vault routes take their own
    `onSecurityEvent` reporting `unlock-method-added` / `unlock-method-removed`
    (passkey/recovery, with the method) and `passphrase-changed`. Apps now get
    login and vault-change alerts from the one hook, without wiring `onAudit`.

## P2 — polish and trade-offs

12. **Conditional/risk-based MFA** beyond `required(userId)`: new device, org role,
    grace periods. Item 4 covers most of this at the policy layer. — *done as
    `requiredWhen(ctx)`*: consulted at each password login alongside `required`,
    with `{ userId, ip, userAgent, knownDevice, seenBefore, previousLoginAt,
    created }` (device cookie + session history), so apps can demand a factor
    from unseen devices, exempt grace periods, or key off anything else they
    know about the user. It only adds requirements — enrollees are always asked.
13. **Secret rotation stories.** — *done as key overlap with re-encryption on use.*
    `createMfaStore(db, key, previousKeys)` / `mfa: { key, previousKeys }`: new
    TOTP secrets encrypt under `key`; verification tries the current key then
    each previous one, and a secret verified under an old key is re-encrypted
    under the current one right there. Recovery codes (HMAC `h1:`) verify under
    any listed key; codes are single-use, so rotation completes as they're spent
    or replaced, after which the old key leaves `previousKeys`. Legacy plain
    sha256 hashes keep working until spent/replaced — a spent code needs no
    migration, and unused ones can't be rehashed without their plaintext.
14. **Passwordless email-link login for users** (the portal pattern generalised; it
    still lands on a locked vault), **social login** (falls out of item 8), and the
    **app-as-IdP** option if third-party integrations ever matter. — *Email-link
    login done; the rest stays out.* `POST /auth/email-login/request|confirm`
    (kind `login`, 15 min default, same anti-enumeration answer and throttling as
    reset): the link replaces the first step via the same `passwordAccepted`
    path as a password, so MFA enrolment/verification still applies and the
    vault stays locked. Social login needs nothing new — item 8's provider list
    takes any OIDC issuer. App-as-IdP (issuing tokens for third parties) remains
    deferred until an integration actually asks for it.
15. **Known limits to document, not necessarily fix:** `none` mode is dev-only
    (`productionProblems` rejects it in prod); vault-unlock rate limiting is
    per-account only; root is a singleton (multiple admins go through
    `AdministratorAccess`, and root's MFA reset stays server-side only).
    — *documented* in vault-service README's "Known limits" (none mode
    dev-only, per-account unlock throttling rationale, one-process-per-database
    for unlocked vaults, root singleton) and module-host DESIGN.md's IAM
    section (singleton root, server-side MFA reset, `AdministratorAccess` for
    further admins). No behaviour change; `productionProblems` already had a
    test refusing `AUTH_MODE=none`.

## Security audit, 2026-12-12

Five parallel audits (crypto/vault core, login/MFA/passkey/OIDC, tokens & data
layer, HTTP routes/CSRF, config/deployment seams). Headline: no unauthenticated
bypass of vault or login was found — the crypto core (AES-256-GCM envelopes,
Argon2id params, HKDF scope derivation, WebAuthn wiring) verified sound. The
exploitable surface was defaults and seams. Fixed in that pass, one commit each:

- Async `onAudit` rejections could crash the process; internal routes leaked raw
  errors (no safe error handler).
- Email case split accounts (case-sensitive writes, insensitive logins):
  canonical lowercase everywhere + unique `lower(email)` index (0009).
- OIDC could link a verified IdP login into a merely-typed squatter account
  (pre-hijacking): linking now requires the target's proven email.
- `createRequireVault` trusted the in-memory cache alone: with a db it now
  enforces session status (disabled/revoked/ended → locked, DEK dropped) and
  always checks the cached vault belongs to the cookie's user.
- Personal API tokens were mintable from a bare cookie and survived every
  password rotation: minting re-authenticates, rotations revoke all tokens.
- Recovery keys/PRF outputs were length-unvalidated: Node's lenient base64url
  decoded garbage to zero bytes (DEK wrapped under a computable KEK). Now
  exactly 24 / 32 bytes, canonical charset.
- Vault passkey challenges never expired and were reusable after failure, and
  passkey unlock failures weren't rate-limited: stamped 5-minute single-use
  challenges, shared unlock limiter, audited denials; malformed bodies 400.
  Method deletion bypassed the authorizer entirely — now `vault:removeMethod`.
- Email-token/invite consumption didn't recheck expiry after async handler
  work; secret inputs were uncapped (Argon2 amplification). Both fixed.
- README example now wires `db` + `webOrigins` (it previously showed neither).

**Round 5 (four-agent hole hunt on the newest code).** Fixed since: proofs are
stamped (`provedAt`) *before* the Argon2 verify at login, password change,
email-change reauth, PAT minting and MFA reauth, with the hash and
`sessionsValidAfter` rechecked after — a rotation landing during verification
ends the in-flight attempt instead of being outrun by its stamp, and the
login rehash is conditional on the verified hash so it can never overwrite a
rotation; the vault factory fences must-change logins itself (`sessionLive`,
not only via an optionally mounted `requireAuth` hook) and unlock handlers
refuse ended sessions before reserving an attempt; step-up's MFA leg is
time-boxed by the login's `authenticatedAt`; unlock rotation also revokes the
old session id at the login gate (a copied pre-unlock cookie dies everywhere,
not only at the vault cache) and recreates a session row when none moved;
invite-accept bumps the device epoch; the OIDC `sid` is stored issuer-scoped,
overwritten/cleared unconditionally at callback and cleared from the cookie
after recording, and back-channel matches the scoped form; `callerOfSession`
requires a live DB session row for the exact session id (no stateless
fallback, no id minting on probes) so the portal's client-realm seam cannot
accept a staff cookie naming a colliding user id; module-host jobs cap
deferrals (terminal failure scrubs the payload). Regression tests pin each
of these (epoch rotation incl. invite-accept, sid end-to-end across two
issuers, rotated-cookie death, step-up MFA freshness + `stepUpMinutes: 0`
escape, rehash second-unlock, populated legacy migration, alternating
limiter instances).

Still open, tracked here rather than half-fixed (each wants a design decision,
not a patch):

1. **Unlocked-session persistence.** — *Step-up defaults landed round 4*
   (`stepUpMinutes`, 0 disables deliberately; authorizer caller now carries
   auth facts); *round 5 time-boxed the MFA leg by `authenticatedAt` — a
   days-old second-factor fact no longer satisfies step-up by itself.* Residual: apps may still widen via their own authorize. Adding unlock methods, changing the
   passphrase, and (password-only) factor changes need no fresh
   re-authentication at the vault layer: a stolen unlocked cookie becomes
   persistent access. Needs step-up defaults (recent-factor or password proof)
   and auth facts in the self-service authorizer caller.
2. **DEK capability lifetime.** — *Handles revoked + zeroized round 3;*
   *peek reads, absolute cap and unlock rotation landed round 4:*
   (lock/drop/overwrite kill outstanding handles and captured scopes'
   decrypts via revoked-checks + buffer zeroization). Still open: idle
   expiry slides on mere reads (status polls, live-socket heartbeats) with
   no absolute unlock cap, and session id is not rotated at unlock, so a
   cookie copied while locked becomes vault-capable when the victim unlocks.
   (Round 4: absolute cap + non-extending peeks + rotation at unlock landed;
   captured-scope encrypt-after-revoke remains a documented residual.)
3. **Module-host internal channel trusts the caller.** Body-supplied
   `userId`/`orgId`/`auth` facts are believed, so the single internal secret is
   root-equivalent for `vault:false` ops and defeats `when` step-up. Needs
   server-side re-derivation and per-contract secrets.
4. **`productionProblems` is an advisory env lint.** — *Partially enforced
   round 3/4:* the env checks were tightened (distinct/non-weak secrets,
   cookie/trust-proxy edges, OIDC issuer+secret) and `mustPassProductionProblems`
   throws them at boot; factories now also refuse in production
   (`NODE_ENV=production`): auth mode `none` without `allowNoLogin` (a
   private deployment only its owner can reach), open signup without
   `allowOpenSignup`, host without `authorize` (or `allowMissingAuthorize`),
   live sockets without origins. Still open: cross-factory consistency
   (same sessionCache instance, origins alignment, secret distinctness
   beyond SESSION≠MFA), which only the assembled config can prove.
5. **Limiter TOCTOU.** — *Done round 3/4:* DB increments are a single atomic
   upsert; login/unlock/reauth reserve before verifying (clear on success).
   Remaining: a global Argon2 concurrency semaphore (CPU/memory ceiling
   under legitimate-traffic floods is deployment sizing, not per-key limits).
6. **Creation races and missing unicity.** — *Done round 3/4:* creation
   throttle, unique indexes on identity triples and credential ids (409
   pre-checks), transactional signup recheck, one-password-method partial
   unique index for first-unlock races.
7. **OIDC lifecycle edges.** — *Mostly done round 3:* discovery/JWKS TTL
   cache with rejection eviction, pending state consumed on entry + 10-min
   expiry, MFA-pending honors `sessionsValidAfter` (with proved-at stamps).
   Sid stored per session since round 4 and issuer-scoped since round 5;
   sid-only tokens end exactly the logins recorded under that issuer+sid
   (pinned end-to-end).
8. **Known-device cookie** is irrevocable for 180 days and survives password
   rotation; needs a server-side device epoch. — *Done round 4: epoch in the
   cookie, bumped on every forced sign-out and password rotation (round 5:
   invite-accept included, with a regression test).*
9. **Mail endpoints** need per-account global caps (per-IP-only today):
   link-churn mail-bombing, unthrottled verification requests, email-change
   enumeration via 409. — *Caps landed in round 2 (per-account budget, verify
   counted, target cap); the 409 enumeration remains open.*
10. **Plaintext session ids at rest** — *Done round 4 (migration 0016):
    column dropped, lookups by hash, cache drops by hash; `sid` column added
    for back-channel logout in the same migration.*
11. **Assorted hardening:** — *KDF bounds, atomic counters, account-store
    audit hook landed (rounds 3–4).* Still open: vault rehash-on-unlock;
    internal routes now emit via onEvent (round 4); GET-initiated OIDC login
    gained a POST form path in the UI (GET remains for API clients);
    CSRF guard still opt-in
    for standalone use (production factory throws don't cover webOrigins —
    tracked under item 4's cross-factory consistency).

**Round 2 (same day, five more audits: client/browser, privacy & lifecycle,
abuse/DoS, enterprise ops, supply chain).** Fixed since: indexes on every
by-user query + sampled bucket prune (hammering any status/list call used to
scan whole tables synchronously); erasure made terminal (`erased_at`,
enable/reinvite refuse, bucket/session cleanup, sign-outs burn open links);
`accounts.export()` DSAR record with no credential material; signup-creation
and per-account mail caps (verify-request was unthrottled); invite
consume-before-hash; KDF parameter bounds on read; client secrets scrubbed
from URLs on mount, `gcTime: 0` on secret mutations, password-typed recovery
fields cleared on settle, clipboard self-clear, PRF fallback requires UV;
`dropAll()`/`revokeEverywhere()` incident levers, `vault.lock` audit,
`engines`, lean tarballs (no src/maps), corrected install URLs and
`productionProblems` wording, `SECURITY.md`. Newly tracked for enterprise
grade, on top of items 1–11 above where not already covered:

12. **Boot-time production enforcement** from constructed config (not env
    names): none-mode, open signup/bootstrap, MFA/requires, linkByEmail,
    authorize presence, cookie/trustProxy values, secret entropy+distinctness,
    OIDC URL/secret checks. — *Factories now throw in production for mode
    `none`, open signup (without acknowledgement), missing host authorize,
    and origin-less live sockets; `mustPassProductionProblems` covers the
    env side. Cross-factory consistency (same sessionCache, aligned
    origins, secret distinctness beyond SESSION≠MFA) remains open.*
13. **Must-change-password** for admin-set temporary passwords, and a
    dormant/last-login lifecycle. — *done 2026-12-12 (round 3):*
    `must_change_password` on the identity (set by accounts.create/resetPassword,
    cleared by change/reset/invite-accept), stamped on the session at login,
    enforced as a 403 fence at every gate (`requireAuth`, `requireCaller`,
    `requireVault`, `requireLoggedIn`, MFA caller — round 4, after a review
    showed the hook-only fence was bypassable via factor enrollment/token
    minting from a flagged session; round 5 also fenced the vault factory
    itself, whose unlock handlers previously trusted the hook), forced-change
    screen in the UI gate;
    `user.last_login_at` stamped per login and exposed via list/export
    for dormant reviews (auto-disable policy remains the app's call).
14. **Actor-attributed audit** for account-store operations (disable/erase/…)
    and internal routes; health/metrics endpoints; audit export to SIEM.
    — *Account-store hook landed (`onAccountEvent`, round 3); internal-route
    audit and health/metrics remain open.*
15. **Release integrity:** — *Mostly landed:* SHA-pinned actions,
    signature+audit gates, SHA256SUMS, SLSA build provenance attestation
    and a best-effort CycloneDX SBOM attached to releases, dependabot.
    Still open: exact-pinned or matrix-tested auth-critical deps (caret
    ranges drift past tested versions), packed-artifact smoke test.
16. **Retention that exists:** — *Landed rounds 3–4:* per-user pruning on
    issue/mint, job payloads scrubbed at terminal states + terminal rows
    pruned after 30 days (sampled, indexed), audit hooks match typed-email
    rows, `secure_delete=ON` in migrateVaultService. Remaining: guaranteed
    global sweeps vs opportunistic pruning (idle installs retain longer).
17. **Secret rotation runbooks** — *Written round 4 in OPERATIONS.md*
    (per-secret rotation procedure + blast radius, incident sequences,
    backup/key custody). Code-side overlaps still missing for session/
    worker/internal secrets (coordinated restart), and DEK rotation
    (re-wrap to a new DEK) does not exist — both documented as such.

## Deliberately kept absent

- **SMS OTP** — phishable and SIM-swappable; email OTP only ever as a recovery path
  once item 1 proves email ownership.
- **Any admin/root path to a user's vault data.** Permissions decide what someone may
  do; encrypted data stays readable only by its owner, root included. A login-password
  reset likewise never unlocks or resets the vault passphrase.

## Suggested first slice

Items 1–3 as one coherent piece: a small lifecycle/session table set modelled on
invites and portal sessions, plus discoverable passkeys. That closes the
most-often-hit end-user gaps while reusing machinery (hashed tokens, rate limits,
audit) that already exists. — *Landed (items 1–3), and the rest of the roadmap
followed item by item; every item above is marked with how it was settled.*

## Open design questions — all settled

- Session registry (item 2): side table — the stateless cookie stays, rows are
  the source of truth for existence/revocation.
- Step-up shape (item 4): policy conditions (`when`), as decided; no separate
  per-action fresh-auth check.
- API tokens (item 7): dedicated service user rows (no new principal kind);
  people hold personal tokens on their own row.
- Multi-IdP (item 8): per-install provider list, as decided; per-org issuers
  deferred until an app needs tenant IdPs.
- Password policy (item 5): pluggable breach checker with a built-in top list.
- Conditional MFA (item 12): `requiredWhen(ctx)` at the login, policy `when`
  at the action layer — the two compose, neither replaces the other.
