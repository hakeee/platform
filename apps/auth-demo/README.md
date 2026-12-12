# Auth demo

A copy-paste starting point for real auth: **two vault-service realms** in one
process — staff (closed signup, IAM, MFA/passkeys, vault) and clients (its own
database and secrets) — plus the portal module bridging them (magic links and
password sign-in). Everything the web app shows is the real `@hakeee/ui` auth
screens; the server is two `createAuthRoutes` mounts and a module-host with
IAM + portal. Start at `server/main.ts`, read top to bottom: it's the whole
backend in one file, sectioned (`client realm` → `staff realm` → `staff app` →
`client app`).

```bash
pnpm --filter @hakeee/auth-demo dev
# web: http://localhost:5191  staff API: 5181  client API: 5182
```

## Try it in order

1. **Owner** (`owner@example.com`): first login creates the account (any
   password ≥ 8 chars). It becomes IAM root. Unlock the vault (choose a
   passphrase), enroll a passkey/authenticator under Security, mint an API
   token.
2. **Temporary staff password** (`temp@example.com` / `temporary1`): log in and
   get forced to change it before anything else works.
3. **Clients page**: send Anna a magic link and open it (the demo prints links
   in the server console and shows them on the page — never in a real app).
   Her password account is already seeded — sign in at `/client-login` with
   `anna@example.com` / `client-temp-1`: forced password change, then the
   portal opens with her records. The create form below the client cards
   provisions more accounts the same way.
4. **Timers page**: sessions, API tokens, open invites and the portal link you
   just sent, counting down live.

Restarting resets everything (in-memory databases by design for a demo).

## Wiring notes (the parts that bite)

- Two session cookies, two ports, one origin via the Vite proxy: staff cookie
  `session` (API 5181), client cookie `client_session` (API 5182). The portal's
  client routes live on the **client app** (`/portal`), so password sign-in and
  the portal share one browser context; magic links point at the web origin.
- `passwordAuth.caller` uses `callerOfSession(clientDb, request)` from
  `@hakeee/vault-service` — the client realm's database, never the staff one.
- `subjectsOf` is the app's own mapping, keyed by the client account's id and
  fixed at provisioning (`clientSubjectByAccount`) — never derived from the
  account's current email. The subject `access` rule denies by default:
  password callers reach only their provisioned subject, staff need the IAM
  permission for the action (a real app checks record access there).
- The demo routes (`/demo/*`) show the rule real routes need: a staff session
  is authentication only — resolve the real caller and check an IAM action
  (`portal:invite`, `iam:users`, …) before acting.
- Secrets are ephemeral per boot in the demo (`secretBytes`), but refused
  unset (and refused reused across realms) under `NODE_ENV=production`; a real
  app reads `SESSION_SECRET` / `MFA_KEY` / client-realm equivalents from the
  environment (see `OPERATIONS.md` at the repo root for the full inventory and
  runbook). Behind a reverse proxy set `AUTH_DEMO_TRUST_PROXY=true` so
  `request.ip` (login-limiter buckets) is the client's, not the proxy's.
