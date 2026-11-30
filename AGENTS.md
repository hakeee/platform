# AGENTS.md

Shared code for the owner's apps (HodyPesTracker in `../web`, Ebba in `../Ebba`, and the next ones). A pnpm
workspace, published as GitHub release tarballs like the platform repos. Working name: `platform`; not on GitHub
yet. The plan behind it is `../web/apps/hodypes/UNIFIED.md` §12.

## Layout

```
libs/       pure libraries, no database
  i18n        typed catalogs (Czech plurals etc.), translated fields { cs, en }, languages as data, Intl formatting, React hooks (./react)
  business    money, VAT per date, IBAN, document numbering; country profiles ./cz (IČO, accounts, QR Platba), ./sk, ./se, ./eu (EPC QR)
  export      one sheet model: CSV (formula guard, parser for imports), ./xlsx, ./pdf
  schedule    recurrence, terms with breaks, exceptions, occurrence keys, rotas, clashes, free slots, time zones
  ai          providers (Ollama, OpenAI-compatible, fake) and an assistant: consent for cloud, timeouts, redaction, usage events
  module-kit  what every module shares: orgOf, refs between modules, JSON columns
modules/    module-host modules: src/contract.ts, schema.ts, server.ts, tests; migrations/ from drizzle-kit
  orgs, snippets, notes, tasks, files, messaging (./smtp), calendar, push, rules, ai
tools/testing   createTestHost: in-memory SQLite, migrations, users with unlockable vaults (private)
scripts/    scaffold.sh, new-module.sh, generate.sh (migrations), check.sh (one package), export-schemas.ts
schemas/    JSON Schema of every contract (generated: `pnpm schemas`), for backends in other languages
```

## Rules for shared code

- **No business logic.** If it knows about lessons, trainers, invoices or dogs, it belongs in an app. Modules take
  what varies from the app as options: templates, feed kinds, triggers and actions, AI tasks, and **access rules for
  records they don't own** (`access: { client: (call, ref, mode) => … }`, a `RefAccess`). They never import another
  module's tables; records elsewhere are `type:id` strings (`client:4`).
- **Org-aware from birth.** Every row has `org_id` (or is deliberately global, like `orgs` itself). module-host passes
  handlers only `userId` and `sessionId` today, so apps with orgs pass `orgOf` (e.g. the session's active org);
  without it everything is org 0. When module-host carries `call.orgId`, `defaultOrgOf` reads it and `orgOf` can go.
- **Every module** ships migrations, privacy hooks (`ctx.privacy.handle`) and declared actions; personal data is
  exported and erased by subject (`client` via the app's ref type, `user`).
- **Peers, one copy.** Modules list module-host, drizzle and zod as peer dependencies; here they resolve from the
  root's devDependencies (`autoInstallPeers: false`). Pinned to the versions module-host and vault-service resolve
  (drizzle-orm 0.45.4, fastify 5.12.8, better-sqlite3 13.0.3, zod 4.6.6), or TypeScript sees two copies.
- **Nothing TLP:AMBER** (EET documents, test certificates): this repo is meant to be public.
- **Country data is data:** VAT rates carry a `from` date; check them with an accountant before production.

## Commands

```bash
nix-shell shell.nix --run "pnpm install"
nix-shell shell.nix --run "pnpm -r run typecheck && pnpm -r run test && pnpm -r run build"
scripts/new-module.sh <name> "<description>"     # a module package (then: pnpm install)
scripts/check.sh modules/<name>                  # migrations + tests + typecheck for one package
scripts/generate.sh [module...]                  # drizzle-kit migrations after a schema change
pnpm schemas                                     # schemas/<module>.json
```

- module-host and vault-service are linked from the sibling checkouts (`link:../module-host`); their source is used
  through the `development` condition (`vitest.shared.ts`), so their `dist/` doesn't need rebuilding for tests.
- Tests: each module's `*.test.ts` builds a host with `createTestHost`, calls operations with `host.client(contract)`
  as `as(user, org)`, and passes `authorize` when a test needs someone to lack an action (without it, everything is
  allowed). Privacy hooks are run through a tiny coordinator module (see notes, files, messaging tests).
- Generated migrations: check the SQL before committing (see `../web/AGENTS.md`, foreign keys and table rebuilds).

## Not done yet

- Web parts (pages, components) for the modules: they ship contract and server only. The first web parts come with
  the app that needs them (the AI demo app, then HodyPesTracker's adoption).
- Moving module-host, vault-service, ui and ai-kit in here (the monorepo question), and the release workflow.
- HodyPesTracker doesn't use any of this yet: its own messaging, notes, calendar and reminders modules move over in
  UNIFIED.md step S4, with a data migration each.
