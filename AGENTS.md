# AGENTS.md

The shared platform for the owner's apps (HodyPesTracker in `../web`, Ebba in `../Ebba`, and the next ones): one
pnpm workspace, each package released on its own as a GitHub release tarball. Not on GitHub yet (meant to be the
public `hakeee/platform`). The plan behind it is `../web/apps/hodypes/UNIFIED.md` §12.

module-host, vault-service, ui and ai-kit were imported with their history (`git log -- packages/module-host`). Their old
repos (`../module-host`, `../vault-service`, `../ui`, `../ai-kit`) are frozen: web (link mode) and Ebba use `packages/*` here,
and web's release installs use the old repos' tarballs until this repo is published. Change things here, not there.
Ebba's Docker build copies this whole repo in (`.dockerignore` keeps `node_modules` out). ai-kit's browser demo is
still in `../ai-kit/demo`; it hasn't moved in yet.

## Layout

```
packages/   the platform itself
  module-host           modules, contracts, server and web hosts, IAM (read its DESIGN.md before adding features)
  vault-service         users, login, sessions, per-user vault (server); sealed boxes: each scope's public key
                        (`sealPublicKey`, derived, never stored) lets anyone seal what only that scope opens unlocked (`unseal`);
                        `./seal` is the browser-safe sealing half (HPKE over WebCrypto), CRYPTOGRAPHY.md
  vault-service-react   headless hooks for it
  ai-kit                local-first AI that never touches disk (a test guards it): Ollama client, speech-to-text and a voice
                        agent against `llama serve` (LFM3 models, `models.ini`; its own `shell.nix` pins llama.cpp), a chat
                        agent with zod tools for any OpenAI-compatible server, decisions (LiquidAI d1). libs/ai is the
                        drafting assistant modules use; the two overlap on Ollama and may merge
  ui                    components and platform screens (vite build; declarations from tsc); palettes (Fern & Clay, Moss,
                        Ember) and swatch colours in its CSS; planner parts from HodyPesTracker (Timeline, editable like a
                        calendar with onBarChange/onCreate; AvailabilityGrid, WeekGrid, AgendaList, DateNavigator, MonthGrid; Timeline `links` draw what waits for what); TraceWaterfall (a trace's spans under their parents, foldable, by service); TimeSeriesChart (stacked columns over time, tooltip, table, `onSelect` to zoom), Sparkline and ServiceMap (who calls whom in columns by call depth, labels only where they fit), in chart tokens (`--chart-1`, `--chart-critical`, checked for colour blindness and contrast in light and dark);
                        DataTable (TanStack Table + virtual rows: sort, filters, resize, reorder, hide, pin, selection,
                        row actions; kept as an import in dist, see vite.config.ts), Popover, DropdownMenu; BlockEditor
                        (Notion-style blocks: / menu, markdown shortcuts, [[ page links, nesting, toggles, drag; `marks` and
                        `onActiveChange` for several people writing at once); FormFields
                        and FormFieldsEditor (forms as data), QrCode, Toast (ToastProvider, useToast: a no-op without a provider)
libs/       pure libraries, no database
  otel        OpenTelemetry for apps: `node --import @hakeee/otel/register` starts traces, metrics and logs over OTLP
              (HTTP, Fastify routes, fetch, pino, the runtime) when an endpoint is set, else nothing; `./web`
              (`startWebTelemetry`) starts the browser SDK only when the server has telemetry on, and `./relay`
              (`otelRelay`, mounted behind the app's login) forwards the browser's spans with the server's identity;
              `telemetryState.set({ "vault.unlocked": false })` puts the instance's state on every span as `app.*`,
              and a tab's on its server's spans as `client.app.*` (W3C baggage, `app.*` only, never sent further);
              `./vitest`, a reporter: each test run as a trace (host `<repo>-checks`, failed, slow and flaky tests as
              spans with file, line, expected and actual), added by `vitest.shared.ts` only when an OTLP endpoint is set;
              `otel-tsc` (bin; every package's `typecheck` script): tsc with its run as a trace under the same host, a
              span per error (file, line, code, message); both carry the revision and how many files were uncommitted,
              so Lantern's `checks` tells whether something was broken before a change (src/checks.ts);
              module-host's own spans and metrics are in its DESIGN.md "Telemetry". The viewer is Lantern (`../lantern`)
  i18n        typed catalogs (Czech plurals etc.), translated fields { cs, en }, languages as data, Intl formatting, React hooks (./react)
  business    money, VAT per date, IBAN, document numbering; country profiles ./cz (IČO, accounts, QR Platba), ./sk, ./se, ./eu (EPC QR)
  export      one sheet model: CSV (formula guard, parser for imports), ./xlsx, ./pdf
  schedule    recurrence, terms with breaks, exceptions, occurrence keys, rotas, clashes, free slots, time zones
  ai          providers (Ollama, OpenAI-compatible, fake) and embedders for search by meaning (the same three) and an assistant: consent for cloud, timeouts, redaction, usage events;
              `limitProvider` for a local server with one slot (colibri): one request at a time, the rest wait in order; `traceProvider` makes every model call a `chat <model>`
              span (GenAI conventions: model, tokens, timings, never text), applied by the ai module; transcribers for
              speech to text (`openAiCompatibleTranscriber`: `/v1/audio/transcriptions`, e.g. `llama serve` with LFM3-Omni; `wavOf`)
  module-kit  what every module shares: orgOf, refs between modules, JSON columns; ./knowledge: the `knowledge` query a
              knowledge source declares (passages with links), BM25 ranking over accent-folded stems, merged by rank with
              vectors' cosine when the source has an embedder (`rankHybrid`), and the `context`
              query a context source declares (what it says about a record, `client:4`, for AI conversations);
              ./automation: the `automation` query and `automate` command an automation source declares (triggers from
              its events or dates, fields with values to pick, actions with typed params), `defineAutomation` to implement them (pass `contract`: event triggers'
              fields are checked against the event's payload, kinds taken from it);
              ./records: the `lookup` query a module with records declares (search by name, labels for refs, as
              the caller), `defineRecords` to implement it; fields and params name the type they hold (`ref: "project"`);
              ./portal: the `portal` and `portalFile` queries a module declares to show the app's clients what's theirs
              (server-only, read as the org's automation account);
              `portalForms` and `portalSubmit` for forms the client fills in there; ./forms: form fields as data and
              `checkAnswers` (ui's `FormFields` renders them); ./metrics: the `metrics` and `measure` queries a metrics
              source declares (points summed by day, week or month, or a value for now, as the caller), `defineMetrics`;
              ./knobs: the `knobs` query a module with per-person defaults declares (`defineKnobs`: choices and a
              default), read in its web part with module-host's `useKnob` (the module's default without a provider);
              ./suggestions: the `suggestions` query a source declares for attune (its proposals worded by it, with
              `applySuggestion`/`revertSuggestion` commands attune calls back)
modules/    module-host modules: src/contract.ts, schema.ts, server.ts, tests; migrations/ from drizzle-kit;
            web parts in src/web.tsx + strings.ts (./web), shown through contract components
  each with a web part (./web); pages and the components other modules show:
  every module is a context source for the ai module and an automation source for rules (calendar has only subscriptions: dates on
  the app's own records, a lesson or a renewal, are the app's date triggers, `createRulesServer({ triggers: { x: { kind: "date", due } } })`);
  orgs (orgs pages, OrgSwitcher; membership attributes the app declares, `createOrgsServer({ attributes })`, typed as form
  fields, checked on save, edited on the org page and offered to rules as `attributes.<key>`), bookings (resources with capacity and opening hours, bookings about any record,
  weekly repeats, a waitlist confirmed when a place frees up, people's clashes; the week calendar, RecordBookings,
  MyBookings; a portal source), forms (forms people build, versioned; filled in by staff about a record or by the
  client in the portal when asked; typed signatures and a SHA-256 per submission; RecordForms), activity (comments with
  replies and @mentions on any record, mentions told through the app's `notify`; a record's history from the other
  modules' events the app maps to it, `sources`; Comments, ActivityFeed), billing (invoices and credit notes for whatever
  the app bills: price list, VAT per country and date from libs/business, numbering, payments, payment QR; the app
  gives the customer, `customerOf`; issued invoices are kept on erasure; RecordInvoices), search (the modules'
  `lookup` queries asked as the caller and ranked, stores nothing; CommandPalette, Ctrl+K, with the app's `hrefOf`),
  fields (custom fields per org on the record types the app offers, as form fields; CustomFields), time (time logged
  per person and day, on any record, or by a timer that stops into an entry; totals by person, record or day and a CSV;
  own time, everyone's with `time:manageAll`; RecordTime), approvals (requests about any record or none, decided by
  any or all of the people asked, with comments; the app's `kinds` bring default approvers, its `notify` tells people,
  rules react to `approved`/`rejected`; RecordApprovals, ApprovalsBadge), reports (dashboards per org of the modules'
  metrics, `metrics: [contracts]`, and the app's `own`; each tile measured as the viewer over a period against the span
  before, a number or bars, CSV; MetricTile; metrics sources: billing, time, bookings, forms, approvals), snippets (the team's pages: tree, blocks, links/backlinks, favourites, per-org and
  shared libraries, each person's private pages, pages kept for a division of the org (the app's `divisions`: their list
  and who works in which), written together (each save says the version
  it started from and is merged with others' block by block, `mergeContent`; who's on the page and in which block), a knowledge source searched by words and, with an `embedder`, by meaning:
  section vectors kept per text hash and model, made when a search first meets them); SnippetPicker), notes (NotesPanel; a context source), tasks (projects, boards
  with an editable timeline by person, column or task, tasks waiting for others (arrows, `unblocked` for rules); projects timeline; MyTasks), files (FilesPanel; uploads and downloads stream through its routes, `POST /files/upload?ref=&name=`, without the vault), messaging (outbox, templates, MessageHistory; ./smtp), calendar (subscriptions,
  CalendarFeeds), push (an inbox per person and org of what `notify` sent: NotificationBell for the header, a
  notifications page; the app's `kinds` of notification with each person's channels (in the app, browser, email
  through the app's `email`) and quiet hours, NotificationSettings; PushToggle; ./sw for the app's service worker; a
  notification given per language, `title: { en, cs }`, is written in each person's, `createPushServer({ languageOf })`),
  profile (each person's own settings, the same in every org: their language, LanguagePicker; `ProfileLanguage` makes the
  app follow it on every device; the `languages` query for whoever writes to people), rules (automation page: `automation: [contracts]`
  plus the app's own triggers (events, or dates on its records) and actions, schedules, date triggers, `{last.x}` chaining; rules shown as flows with a
  run strip, "coming up" and a map of what starts what; RecordRules: the rules naming one record, then those acting on every record of its kind (a trigger field holding the kind, `ref: "client"` or kind `ref`, that no condition narrows away); records picked by searching the modules' `lookup`; conditions fit the field's kind (a list, a person, yes/no, more or less than a
  number, after or before a day: fields of kind `date`, timestamps compared by their day); typing `{` in a text param offers the values available there,
  and a rule using one that won't be there is refused, src/placeholders.ts), portal (clients, who aren't users, get a
  magic link by email, once and for 15 minutes, to the address the app has for them; a client session behind an HttpOnly
  cookie reaches only the portal's public routes; PortalAccess for staff, PortalApp for the client's own page; sources:
  notes (final notes for the client), messaging (emails sent to their address), files (shared on their record), plus the
  app's sections), ai (settings, assistant
  and prompts pages, DraftButton, AskKnowledge, Assistant: system prompts built in, from the app's tasks or written per org
  or person, records attached as context, answers refined in turns, streamed as they are written (`/ai/stream`, `/ai/chat/stream`), conversations kept per person
  (`keepConversationsDays`, gone with the person or a client they were about); `knowledge: [contracts]` and `context: [contracts]`
  read as the caller, so AI sees only what the person asking may; per org, admins switch tasks and sources off (`/ai`);
  people's own say over their details: the app's `consent: { types, of }` answers yes/no/not asked per record, the org
  counts "not asked" as no (`optIn`, the default) or yes (`optOut`); drafts `about` a record without it are refused,
  conversations leave it out (`withheld`), search doesn't offer it; `forget` drops the conversations about a record;
  speaking instead of typing: `speech: { transcriber, origins }` serves a Micdrop WebSocket at `/ai/dictate` (the
  browser's `@micdrop/web` finds the turns, each turn's PCM goes to the transcriber, text comes back, nothing kept;
  the app registers `@fastify/websocket`), `DictateButton` beside any field, switched off per org as "dictation"),
  attune (the app learns each person's habits from module-host's `observe` (page and command names, never contents),
  counted per day and part of the day in their vault, and proposes one small change at a time they accept, put off or
  decline: pin a page they open every Monday morning, a knob value they keep choosing, hide a nav entry they never
  open; never changes anything unasked; limits built in (one open suggestion per surface, 3 a week, "not now" doubles
  its wait, "never" is final, nothing while paused); `AttuneProvider` around the app (it also provides knobs),
  `Suggestion`, `Pinned`, `ResumeCard` ("pick up where you left off"), `useAttunedNav`, a "what the app learned" page
  with undo, pause and forget; metrics: accepted, undone, declined; DESIGN.md has the principles),
  capture (a thought inbox that works offline and locked: `./offline` seals each entry on the device to the person's
  capture scope before it's stored, `drop` takes sealed entries without the vault, `settle` opens them on unlock; the
  app's `kinds` (idea, feeling, task) and the `captured` event route them on: a module that takes a kind reads it
  with `get`, stores it, then `remove`s it from the inbox (Ebba's journal entries); device ids are remembered 30
  days, so a resend after a lost reply is skipped even once the entry is gone. Sealing needs WebCrypto, which browsers
  only give HTTPS and localhost pages: on plain HTTP the box sends with `write` and the server seals on arrival,
  online only. CaptureBox, CaptureInbox with an `entry.actions` slot), collections (each person's own lists with fields as data, entries
  encrypted with their vault; lookup, labels and metrics sources; a context source giving the assistant a list's
  shape and size, never its entries; not an automation source: rules run as the org's account, which can't open a
  person's vault; QuickAdd), prototypes (small features a model sketches from the person's ideas and habits:
  a bundle of data pieces - a collection, quick add, chart, prompt, note, reminder, pin - installed and undone
  as one unit through the other modules' commands as the person, or one app piece of generated code in a sandboxed
  frame with no network, reaching data only through granted capabilities checked again as a session policy
  (module-host); code pinned by hash; a person's own provider and key in their vault with a monthly budget; sharing
  by description only (never data) to the app owner, who publishes a template or graduates it with a brief for a
  coding agent; a suggestions source for attune; SketchButton, DueReminders; PROTOTYPES.md). attune, capture and
  prototypes are neither context nor automation sources: what they hold is the person's own. Every operation of the
  four acts on the caller's own data only (prototypes' owner operations excepted): apps grant them to everyone,
  read-only roles included (the demo's `PersonalSpace` policy: `attune:*`, `capture:*`, `collections:*`,
  `prototypes:*` minus the owner operations);
  telemetry (reads what the OpenTelemetry Collector wrote to ClickHouse, the exporter's `otel_*` tables, as a read-only
  user: `hosts` with their health, `search` over spans or logs with a query model compiled to parameterized SQL (the SQL
  comes back with the rows; `fields` brings chosen attributes along per row), `aggregate` (matches grouped by a key: count, failed, avg/p50/p95/max, first, latest, the
  latest trace) and `facets` (top values per key, the search page's one-click filters), one `trace` with its logs and
  the lines hosts wrote while it ran without a trace id (`nearby`); keeps only saved searches (per org, `save`/`saved`/`remove`,
  a saved page with each one's matches lately), some with an alert (count, failed or p95 over a window, above a number),
  checked every minute (`checkMs`), emitting `alerted` once when one starts firing and once when it resolves, as the org
  (userId 0): the app tells people (Lantern: push's `notify`); `orgAttribute` scopes rows by org when the
  Collector stamps one; queries as text, `parseQueryText`: `service=demo duration>250ms has:attr.x "words" -noise`;
  conditions are an `and`/`or` expression tree (`OR` and parentheses in text; the search page's layered filter builder
  edits the same tree: searchable property dropdown, operator per row, groups that match all or any),
  `series` counts matches per clean time step (the search's histogram, a column zooms in), hosts carry a requests `trend`,
  `serviceMap` joins client spans to the requests they started (or names the peer that sends none: sqlite, ClickHouse);
  pages: hosts, search with the query in the address (facet chips, removable filter chips, grouped results), a service map, a trace as ui's TraceWaterfall with a span's attributes and its (plus nearby) log lines; the
  demo reads its own telemetry with `LANTERN_CLICKHOUSE_PASSWORD`; Lantern, `../lantern`, is its app)
apps/demo   every ui component and module web part against a real server with seeded data (`pnpm demo`, http://localhost:5190; `PORT` moves it, the API takes the next port);
            documentation and inspiration for real pages. Add new components and module parts to it (private)
tools/testing   createTestHost: in-memory SQLite, migrations, users with unlockable vaults; ./web (mountWeb; `refresh()` stands in for
                live events) and ./dom for web parts (happy-dom's document, storage and DOM classes as globals) (private)
scripts/    scaffold.sh, new-module.sh, generate.sh (migrations), check.sh (one package), export-schemas.ts
schemas/    JSON Schema of every contract (generated: `pnpm schemas`), for backends in other languages
```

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
                                                 # (--since master, --staged, --all; full output in $TMPDIR)
scripts/generate.sh [module...]                  # drizzle-kit migrations after a schema change
pnpm schemas                                     # schemas/<module>.json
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
packages, keep their versions equal) and push the tag. CI tests, packs and creates the release; it's never
replaced, since apps' lockfiles hold the hashes. Release URLs:
`https://github.com/hakeee/platform/releases/download/<tag>/hakeee-<name>-<version>.tgz`.
A package's `workspace:*` dependencies become the exact version when packed, so release those first (modules need
`module-kit`). `@hakeee/i18n` is a peer of module-host's `./web` (one `LanguageProvider` context for app and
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
- Publishing (GitHub repo, first releases). web's link mode and Ebba already use `packages/*` (2026-12-02), but
  web's release installs still use the old repos' tarballs until then. Ebba's `modules/ai` uses `packages/ai-kit` (2026-12-19).
  ai-kit's demo is still to move.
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
