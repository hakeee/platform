# AGENTS.md

The shared platform for the owner's apps (HodyPesTracker in `../web`, Ebba in `../Ebba`, and the next ones): one
pnpm workspace, each package released on its own as a GitHub release tarball. Public at
https://github.com/hakeee/platform since 2026-12-20. The plan behind it is `../web/apps/hodypes/UNIFIED.md` §12.

module-host, vault-service, ui and ai-kit were imported with their history (`git log -- packages/module-host`). Their old
repos (`../module-host`, `../vault-service`, `../ui`, `../ai-kit`) are frozen: web (link mode) and Ebba use `packages/*` here,
and web's release installs use this repo's releases. Change things here, not there.
Ebba's Docker build copies this whole repo in (`.dockerignore` keeps `node_modules` out). ai-kit's browser demo moved
in as `apps/ai-kit-demo` (2026-12-21).

## Layout

Each package's README.md says what it does, its options, components and gotchas: read it before working on a
package (and module-host's DESIGN.md before adding features to it). This index is only for finding the package.

```
packages/   the platform itself
  module-host           modules, contracts, server and web hosts, IAM, people, live events, observe, telemetry spans
  vault-service         users, login, sessions, per-user vault (server); sealed boxes; ./seal for browsers
  vault-service-react   headless hooks for it
  app-kit               what an app's server needs around its modules: accounts, settings, account emails, commands,
                        the build, a NixOS module (README: how to make a new app)
  ai-kit                local-first AI that never touches disk: Ollama, speech-to-text, voice and chat agents, decisions
  ui                    components, platform screens, palettes; planner, charts, TraceWaterfall, DataTable, BlockEditor
libs/       pure libraries, no database
  otel        OpenTelemetry for apps (./register, ./web with web vitals, ./relay, state), checks as traces (./vitest, otel-tsc)
  i18n        typed catalogs (Czech plurals), translated fields { cs, en }, languages, Intl formatting, ./react
  business    money, VAT per date, IBAN, document numbering; country profiles ./cz, ./sk, ./se, ./eu
  export      one sheet model: CSV, ./xlsx, ./pdf
  schedule    recurrence, terms with breaks, exceptions, rotas, clashes, free slots, time zones
  ai          providers, embedders, the drafting assistant, limitProvider, traceProvider, transcribers
  module-kit  what modules share: orgOf, refs, JSON columns; the source contracts: ./knowledge, ./automation,
              ./records, ./portal, ./forms, ./metrics, ./knobs, ./suggestions
modules/    module-host modules: src/contract.ts, schema.ts, server.ts, tests; migrations/ from drizzle-kit;
            web parts in src/web.tsx + strings.ts (./web), shown through contract components
  orgs        organizations, OrgSwitcher, membership attributes the app declares
  bookings    resources, opening hours, bookings about any record, repeats, waitlist; a portal source
  forms       forms people build, filled in by staff or by the client in the portal, signatures
  activity    comments with replies and @mentions, a record's history from the modules' events
  billing     invoices and credit notes, VAT per country and date, numbering, payments, payment QR, PDFs with a logo, by email
  search      the modules' `lookup` queries ranked, stores nothing; CommandPalette (Ctrl+K)
  fields      custom fields per org on the app's record types
  time        time logged per person and day on any record, timers, totals, CSV
  approvals   requests about any record, decided by any or all asked; `approved`/`rejected` for rules
  reports     dashboards per org of the modules' metrics sources; MetricTile
  snippets    the team's pages: blocks, links, written together, private and division pages, search by meaning
  notes       NotesPanel on any record
  tasks       projects, boards, an editable timeline, tasks waiting for others
  files       uploads and downloads on records, streamed through its routes
  messaging   outbox, templates, MessageHistory; ./smtp
  calendar    calendar links (ICS): each person arranges their own from the app's sources (CalendarLinks, CalendarFeeds)
  push        an inbox per person of what `notify` sent, channels, quiet hours, browser push (./sw)
  profile     each person's own settings across orgs: their language
  rules       automations: triggers (events, dates), conditions, actions, schedules, `{placeholders}`
  portal      clients' own page by magic link: their notes, emails, files and the app's sections
  ai          assistant, drafts, prompts, conversations, consent per record, dictation (Micdrop)
  attune      learns each person's habits and proposes one small change at a time
  capture     a thought inbox that works offline and locked (sealed on the device)
  collections each person's own lists, encrypted with their vault; QuickAdd
  prototypes  small features a model sketches for one person, installed and undone as a unit (PROTOTYPES.md)
  telemetry   OpenTelemetry data from ClickHouse: hosts, search, aggregate, traces, saved searches with alerts
apps/demo   every ui component and module web part against a real server with seeded data (`pnpm demo`) (private)
apps/ai-kit-demo   ai-kit against local models: assistant, speech to text, model comparison, decisions (`pnpm ai-demo`)
tools/testing   createTestHost, ./web (mountWeb) and ./dom for tests (private)
scripts/    scaffold.sh, new-module.sh, generate.sh (migrations), check.sh (one package), affected.mjs, pre-commit.mjs, unreleased.mjs
schemas/    JSON Schema of every contract (generated: `pnpm schemas`), for backends in other languages
```

Every module has a web part with pages and the components other modules show. Every module is a context source for
the ai module and an automation source for rules (calendar has only subscriptions: dates on the app's own records,
a lesson or a renewal, are the app's date triggers, `createRulesServer({ triggers: { x: { kind: "date", due } } })`).
attune, capture and prototypes are neither context nor automation sources: what they hold is the person's own.
Every operation of attune, capture, collections and prototypes acts on the caller's own data only (prototypes'
owner operations excepted): apps grant them to everyone, read-only roles included (the demo's `PersonalSpace`
policy: `attune:*`, `capture:*`, `collections:*`, `prototypes:*` minus the owner operations).

## Rules for shared code

- **No business logic.** If it knows about lessons, trainers, invoices or dogs, it belongs in an app. Modules take
  what varies from the app as options: templates, feed kinds, triggers and actions, AI tasks, and **access rules for
  records they don't own** (`access: { client: (call, ref, mode) => … }`, a `RefAccess`). They never import another
  module's tables; records elsewhere are `type:id` strings (`client:4`).
- **Org-aware from birth.** Every row has `org_id`, child rows included (or the module lists the table in
  `globalTables`, like `orgs_org`). Handlers scope by `orgOf(call)` (module-kit): `call.orgId`, which module-host's
  `orgs` option resolves per request, or 0 in apps without orgs. `createTestHost` turns the host's org guard on, so a
  table without `org_id` fails every test of its module (`packages/module-host/DESIGN.md` "Organizations").
- **Every module** ships migrations, privacy hooks (`ctx.privacy.handle`) and declared actions; personal data is
  exported and erased by subject (`client` via the app's ref type, `user`). Its web part, when it has one, brings
  its UI strings as an `@hakeee/i18n` catalog in at least `en` and `cs` (`webModule({ strings })`, `mod.useT()`,
  nav `label: (t) => t("nav")`); apps reword them with `createWebHost({ strings })` (module-host DESIGN.md
  "Module strings").
- **A module guards its own administration.** What only admins should do (settings, wording, automations, everyone's data) needs a declared
  action (`actions: ["manage"]`) checked with `ctx.can` in the handler. Don't leave it to apps to deny the operation by name: one that
  forgets has a hole. Apps' everyday roles deny `*:manage*`.
- **Peers, one copy.** Modules list module-host, drizzle and zod as peer dependencies; here they resolve from the
  root's devDependencies (`autoInstallPeers: false`, so a package needing a peer lists it as a devDependency).
  Packages depend on each other with `workspace:*`. The lockfile keeps one copy of fastify, drizzle-orm,
  better-sqlite3, react and zod; apps linking these packages must pin the same versions (`../web/AGENTS.md`).
- **Latest versions.** Dependencies are kept on their latest releases (`pnpm -r outdated`), except `@types/node`,
  which follows the Node major we run (24).
- **Nothing TLP:AMBER** (EET documents, test certificates): this repo is meant to be public.
- **Country data is data:** VAT rates carry a `from` date; check them with an accountant before production.

## Commands

```bash
nix-shell shell.nix --run "pnpm install"
nix-shell shell.nix --run "pnpm -r run typecheck && pnpm -r run test && pnpm -r run build"
scripts/new-module.sh <name> "<description>"     # a module package (then: pnpm install)
scripts/check.sh modules/<name>                  # migrations + tests + typecheck for one package
node scripts/affected.mjs typecheck test         # only the packages a change touches (+ dependents), failures only
                                                 # (--since master, --staged, --all; full output in /tmp)
scripts/generate.sh [module...]                  # drizzle-kit migrations after a schema change
pnpm schemas                                     # schemas/<module>.json
pnpm unreleased                                  # packages changed since their release, in release order
pnpm format                                      # Prettier over the repo (CI runs format:check)
```

- Commits run `.githooks/pre-commit` (`git config core.hooksPath .githooks`): Prettier on the staged files and the
  typecheck of the packages they touch (`scripts/pre-commit.mjs`, also used by Lantern, HodnyPes and Ebba). Commit
  work in progress with `--no-verify`.
- Formatting is Prettier's (`.prettierrc.json`, 160 columns): run `pnpm format` before committing instead of
  formatting by hand. Generated files (migrations, schemas, the lockfile) and Markdown are left alone
  (`.prettierignore`). The commit that first formatted everything is in `.git-blame-ignore-revs`.

- module-host and vault-service export their source under the `development` condition (`vitest.shared.ts`,
  `customConditions` in `tsconfig.base.json`), so tests and typechecks don't need their `dist/` rebuilt. ui only
  exports `dist/`: build it after changing it.
- TypeScript 7: no JavaScript compiler API, so tools built on it (vite-plugin-dts, API Extractor) don't work.
- `patches/`: `@fastify/websocket`'s `injectWS` sends `Sec-WebSocket-Version` as a number, which ws 8.23.1 refuses;
  only module-host's tests use it. Drop the patch once upstream sends a string.

## Releases

Each package has its own version. Bump it, commit, tag `<name>-v<version>` (the package name without `@hakeee/`:
`module-host-v0.2.0`, `ui-v0.2.0`, `module-messaging-v0.1.0`; `vault-service-v<x>` releases both vault-service
packages, keep their versions equal) and push the tag (one tag per push: GitHub starts no workflow for a push of more than three tags). CI tests, packs and creates the release; it's never
replaced, since apps' lockfiles hold the hashes. Release URLs:
`https://github.com/hakeee/platform/releases/download/<tag>/hakeee-<name>-<version>.tgz`.
A package's `workspace:*` dependencies become the exact version when packed, so release those first (modules need
`module-kit`). `pnpm unreleased` lists what changed since its release but kept the version, in that order; CI prints it
on every push as a reminder. `@hakeee/i18n` is a peer of module-host's `./web` (one `LanguageProvider` context for app and
modules): release it before module-host 0.3.0, and apps using `./web` from release tarballs install it too. The old repos' releases stay where they are.
- Tests: each module's `*.test.ts` builds a host with `createTestHost`, calls operations with `host.client(contract)`
  as `as(user, org)`, and passes `authorize` when a test needs someone to lack an action (without it, everything is
  allowed). Privacy hooks are run through a tiny coordinator module (see notes, files, messaging tests).
- Web part tests render against the real server module with `mountWeb(testHost, { serve, modules, path, language,
  access })` from `@hakeee/testing/web`, imported first (it installs happy-dom; not `@vitest-environment happy-dom`,
  which transforms server code for the browser and breaks `import.meta.url`). Requests go to `host.client(contract)`
  as the current caller (`actAs`, `remount`), people come from the test `user` table, and `until`, `click`, `type`,
  `submit`, `byLabel` and `button` come with it (`modules/notes/src/web.test.tsx`, `modules/tasks/src/web.test.tsx`).
  Other requests (module routes, `ctx.routes`) go to the real routes as the caller, with their vault unlocked.
- Route tests register `host.routes` on a Fastify app and send `x-test-user: 3` (and `x-test-org: 1`) to call as that
  user; routes needing the vault need `unlock(3)` first (`modules/ai/src/ai.test.ts`, "streaming routes").
- Users in web parts: `useMe()`, `<PersonName>`, `usePeople()` from module-host/web (DESIGN.md "People"); never
  emails, and keep working without a `<PeopleProvider>`.
- Apps with their own Tailwind build one stylesheet: ui's theme and `@source` for `@hakeee/ui` and the modules'
  sources (`apps/demo/src/index.css`). Importing `@hakeee/ui/style.css` next to their own Tailwind loads two copies of
  the utilities, and ui's `.hidden` then beats the app's `md:block`.
- Web parts take `@hakeee/ui`, `@hakeee/i18n` and react as optional peers (server-only installs skip them), and
  other modules show them through the contract (`<mod.Component of={notesContract.components.NotesPanel} …/>`),
  never by importing the file.
- Generated migrations: check the SQL before committing (see `../web/AGENTS.md`, foreign keys and table rebuilds).

## Not done yet

- Web parts: every module has one. Calendar links need
  `createWebHost({ publicUrl })`. Every module now peers on module-host `^0.3.0`, so they release after it.
- Knowledge base: only snippets searches by meaning (`createSnippetsServer({ embedder })`); other knowledge sources
  would use module-kit's `rankHybrid` the same way. Pages are written together block by block, not
  character by character: two people typing in one block at once, the later save's text wins (presence shows who's in
  which block, kept in one server process's memory). Undo works within a block only.
- Published 2026-12-20: every package has its first release, each with a CycloneDX SBOM (`pnpm sbom`, production
  dependencies; the first releases' were attached afterwards). web's link mode and Ebba use `packages/*`; web's release
  installs use this repo's releases (merged into its main 2026-12-21). Ebba's `modules/ai` uses
  `packages/ai-kit` (2026-12-19).
- Attune, capture, collections (2026-12-13): Ebba's capture screen uses `capture` (kinds `journal`, moved into its
  journal by its app module, and `idea`, kept in an "Ideas" inbox); its old plain-text IndexedDB queue is only
  drained. No module declares knobs yet (tasks' default view would be the first). Collections are personal only;
  shared ones would be org data, readable by the assistant and rules. No personal automations yet: rules belong to
  the org and run as its account, so they can't see or act on a person's own (vault) data.
  AI-built prototypes on top of these are built (2026-12-13): the `prototypes` module, session policies in
  module-host, attune's suggestion sources, and Ebba wired with them; PROTOTYPES.md has the design. Ebba's
  single-person variant offers a proven prototype as "make it a lasting part of the app?" instead of sharing.
- HodyPesTracker doesn't use any of this yet: its own messaging, notes, calendar and reminders modules move over in
  UNIFIED.md step S4, with a data migration each.
