# module-host design

Build an app out of **modules**: features that are kept apart and talk to
each other only through typed contracts. Modules are composed at build
time and run in one process. The goal is structure and type safety, not
a sandbox: you trust what you build and deploy.

## A module

One package per feature, with up to four entry points:

```
@app/module-people/
  contract   ← public: zod schemas + types. The only thing others import for data/UI access.
  schema     ← its Drizzle tables. Others import these only for foreign keys (see "Database").
  server     ← defineServerModule(...): handlers, routes, event subscriptions, migrations
  web        ← webModule(...).define(...): pages, nav entries, slot contributions
```

**Packaging:** `contract`, `schema` and `server` are compiled (`dist/`) for
Node. `web` ships as TypeScript source and is compiled by the app's
bundler. That keeps UI dependencies (component libraries, icons) out of
server images entirely; the module's `tsc` build excludes its web entry.

Any of these can be missing:

| Kind | Has | Example |
|---|---|---|
| Full feature | contract, server, web | people: data and pages |
| Backend + hooks, no UI | contract, server | an import job, or a data source other modules display. Its contract *is* its frontend hooks: any web module can `useModule(contract)` with no web package needed. |
| Backend + UI kit | contract, server, web with only `components` | offers pickers/chips others place, no pages of its own |
| UI only | web (requires someone else's contract) | an alternative dashboard over people, or widgets contributed to other modules' pages |
| Server-only plumbing | server, no contract | a module that only subscribes to events |

## Contracts

```ts
export const peopleContract = defineContract({
  id: "people",            // also the vault scope, route prefix and table prefix
  version: 1,              // bump on breaking changes; hosts refuse to boot on mismatch
  queries:  { get: { input: z.object({ id: z.number() }), output: personDto } },
  commands: { update: { input: ..., output: ... } },
  events:   {
    renamed: { payload: z.object({ id: z.number() }), live: true, invalidates: ["get"] },
    audited: z.object({ id: z.number() }),            // short form: server-side only
  },
  pages:    { detail: { path: "/people/:id", params: z.object({ id: z.coerce.number() }) } },
  slots:    { "detail.sections": slot<{ personId: number }>() },
  components: { PersonPicker: component<{ onPick(id: number): void }>() },
  entities: { person: { page: "detail", labels: "labels" } },
});
```

- **Schemas are Standard Schema** (zod 4 implements it). module-host never
  imports zod, so different zod copies across linked repos don't clash.
- **JSON-safe only.** The same operation is called over HTTP from the
  browser and in-process on the server; both must see identical values.
  Use strings for dates.
- **`serverOnly: true`** on an operation: other modules can call it
  (in-process or across processes), but it isn't served to browsers. Use
  it for things like AI generation.
- **Both directions are validated.** Input is checked at every boundary (a
  400 over HTTP). Output is checked too, and parsing strips fields the
  contract doesn't declare, so a handler can't leak extra data.
- **Entities** make many modules feel like one app. Any module can show
  and link `people.person #3` (`<EntityLink>`), and can add UI to its page
  through slots, knowing only the contract.

## Composition and versions

Apps list top-level modules; `requires` pulls in the rest:

```ts
requires: [peopleServer]     // a module: installed automatically along with this one
requires: [peopleContract]   // a contract: someone must implement it (checked on the server)
```

At boot, each host checks the following:
- ids are unique;
- each contract has one implementation per side;
- required contracts exist (server side only, see below);
- every required `version` equals the implementation's;
- `requires` has no cycles (events may flow both ways);
- tables and foreign keys follow the database rules below.

Any failure stops the boot.

**Versioning:** contracts carry an integer version, not semver. Inside one
workspace everything moves in lockstep, so ranges add nothing. The version
check catches the cross-repo case: a module built against `people` v1 next
to an implementation of v2. Package versions themselves are pnpm's job.

The web host doesn't require contract implementations, because a UI-only
module over a backend-only contract has nothing to find on the web side.
The server host enforces them. `GET /m/_manifest` lists what the server
runs, which is enough for a later browser-side check.

## Server

```ts
export default defineServerModule({
  contract: peopleContract,
  requires: [journalServer],
  schema, migrationsFolder,
  implement: (ctx) => ({ queries: { get: (call, { id }) => ... }, commands: { ... } }),
  setup(ctx) {
    ctx.on(journalContract, "entryCreated", (call, payload) => ...);
    ctx.routes((app) => app.post("/upload", ...));   // for things that don't fit an operation
    ctx.publicRoutes((app) => app.get("/:token", ...)); // no login: feeds, webhooks
  },
});
```

- **`ctx.use(contract)` is typed from `requires`.** Using a contract the
  module didn't declare is a compile error, and a runtime error as well.
- **Calls carry the caller.** Handlers receive `call` =
  `{ userId, sessionId, vault }`, where `vault` is *the module's own*
  vault scope (named after its id). A module can only decrypt its own
  data; other modules get plaintext only through its contract. In-process
  calls pass the caller along: `people.queries.get(call, { id })`.
- **`legacyEncryption: true`** additionally exposes `call.legacy` (the
  vault's pre-scope format), for modules whose existing rows predate
  scopes. New modules shouldn't need it.
- **Expected failures:** throw `OperationError(404, "not found")`. Over
  HTTP it becomes that status.
- **HTTP:** every operation is served at `POST /<prefix>/<module>/rpc/<op>`,
  behind the app's auth hook. A locked vault gets a 423.
- **Public routes** (`ctx.publicRoutes`) are reachable **without a
  login**, for things a browser session can't carry: calendar feeds,
  webhooks, booking pages. The app mounts `host.publicRoutes` under its own
  prefix (e.g. `/p`), *outside* its auth hook, and the module authenticates
  each request itself (a secret token, a signature). Web parts link to
  them with `host.publicUrl(path)`, an absolute URL under
  `createWebHost({ publicUrl })` (undefined when the app doesn't set it). The host rate-limits
  them per IP (`publicRateLimit`, default 120 a minute; IPv6 per /64) and turns an
  `OperationError` into its status. To act as a user, call operations with
  `{ userId, sessionId }`: they go through IAM like any other call, so a
  feed shows only what its owner may see. Only `vault: false` operations
  work that way, since there is no unlocked session behind the request.
- **`vault: false`** on an operation lets it run for a logged-in caller
  whose vault is locked (e.g. the user's email, a count, a setting). Its
  handler gets only `{ userId, sessionId }`, with no vault scope, so the
  compiler stops it from decrypting anything. Whatever it returns is
  readable by anyone holding the login cookie, so it must be plain data.
  It needs the host option `requireCaller` (vault-service's
  `createRequireCaller`), and the host refuses to boot without it.
  Custom routes get the same with `ctx.requireCaller(request, reply)` (the
  caller in the request's org, or a refusal sent), where `ctx.requireCall`
  needs the vault; files' upload and download use it.
- **Events** run in-process after `emit` and are awaited, also while the
  emitter's vault is locked: the subscriber's `call.vault` then throws
  `ModuleVaultLockedError` when touched, so plain-data work still runs. Each subscriber
  gets its own call context. A failing subscriber is logged and doesn't
  fail the emitter.
- **Privacy (GDPR) hooks.** A module says how to export and how to erase
  what it holds about one data subject: `ctx.privacy.handle("user", {
  export, erase })`, or an app-defined subject such as `"client"`. A
  coordinating module runs everyone's with `ctx.privacy.run("export" |
  "erase", call, subject, id, { terms, id })`.
  - Exports run in dependency order, erasures dependents first (contract
    requirements count).
  - Hooks get the requesting caller, plus the module's own vault scope when
    the request runs unlocked, so encrypted data can be exported only by its
    owner. `terms` (e.g. a name) let hooks list free text that mentions the
    subject for a person to review; `id` lets a hook whose part arrives later
    tie it to the request.
  - `erase` returns a report: `removed`, `anonymized`, `kept` (with why) and
    `review` items.
  - With the host option `requirePrivacy`, every module with tables must
    register hooks or call `ctx.privacy.none(reason)`, or the host refuses to
    boot. Off by default. The built-in IAM module handles `"user"` (its roles;
    root is never erased).

### Database

One SQLite database, with ownership checked at boot:

1. Each table belongs to exactly one module (`schema`).
2. Tables are named `<id>_...`. Tables that predate the module go in
   `legacyTableNames`, because renaming them would mean migrating live data.
3. Foreign keys may point only at the module's own tables, at tables of
   modules it requires **as modules** (always installed alongside it), or
   at the host's `sharedTables` (vault-service's `user`). Requiring only a
   contract doesn't allow foreign keys, since its implementation could be
   swapped. Reference that data by id through the contract instead.

Each module owns its migrations, tracked in `__module_<id>_migrations`.
They run in dependency order after vault-service's and before the app's
own: `createServerHost(...).migrate()`, or `migrateModules(db, modules)`
without a host. **Adopting existing tables:** make the module's first
migration `IF NOT EXISTS`, then remove those tables from the app's old
migration history. That's how vault-service took over its tables.

## Web

```tsx
const mod = webModule({ contract: peopleContract, requires: [journalWeb] });

function PersonPage({ params }: PageProps<typeof peopleContract.pages.detail>) {
  const people = mod.useModule(peopleContract);        // typed from requires
  const person = people.queries.get.useQuery({ id: params.id });
  return <>
    <h1>{person.data?.name}</h1>
    <Slot slot={peopleContract.slots["detail.sections"]} props={{ personId: params.id }} />
  </>;
}

export default mod.define({
  pages: { detail: PersonPage },                       // one component per contract page, enforced
  nav: [{ label: "People", to: peopleContract.pages.list, activeOn: [peopleContract.pages.detail] }],
  contributions: [contribute(journalContract.slots["entry.footer"], MentionedPeople)],
});
```

- Modules are **declared first and defined after**, so components written
  in between can call `mod.useModule`, typed against the module's requires.
- **Data hooks** come from the contract over TanStack Query:
  `.useQuery`, `.fetch`, `.key`, `.invalidate`, `.useMutation`, `.call`.
  Query keys are `[contractId, op, input]`, so invalidating `[contractId]`
  covers a whole module.
- **Running commands:** `useRun(textOf, refresh)` gives `run` (what the action returned, or undefined), `did`
  (whether it worked) and `problem`, the text of the last failure; it refreshes afterwards either way.
  `problemOf(error, { 403: t("error.forbidden"), other: t("error.other") })` picks the module's own words by
  status (a function gets the server's message). Show it with ui's `<Problem>{problem}</Problem>`.
- **Router:** the host owns a small router. Paths come from contracts and
  params are parsed by the page's schema. `<Link to={page} params={...}>`
  is type-checked across modules, and the more specific path wins.
  Params the path doesn't name go to the query string (`/telemetry/search?q=…`,
  unset and empty ones left out), so a page's state can be a link; they arrive
  as strings (`z.coerce.number()`, `.optional()`), and the path's win a clash.
  TanStack Router was avoided because its type inference wants one route
  tree built in one place, which fights composing separately built modules.
- **Slots** render every contribution in order, each inside an error
  boundary, so one broken module can't blank another module's page.
  `useSlot(slot)` gives the raw list for custom layouts.
- **Nav** comes from the modules (`useNav()`, `useNavBadge(item)`). The
  app shell decides how to draw it.
- **`<EntityLink>` batches:** label lookups made in the same tick go out as
  one request per entity type, so a timeline of 50 person links is one
  call.
- **Locked vs unlocked:** by default an app renders modules only once the
  vault is unlocked. To render them while only logged in, pass the vault
  state to `<ModuleHostProvider unlocked={...}>`. Then queries that need the
  vault pause instead of failing with 423, `useVaultUnlocked()` and
  `<WhenUnlocked fallback={...}>` let a page show locked and unlocked parts,
  and on lock the cached results of vault queries are cleared, so
  decrypted data doesn't stay on screen. `createWebHost({ onVaultLocked })`
  is called on any 423, for re-checking vault state.
- **`useContractVersionCheck()`** compares the contracts this bundle was
  built against with the server's `/_manifest`. A mismatch usually means a
  stale tab after a deploy, so prompt a reload.

### People

Modules store users as ids (authors, assignees); the app says who the
current user is and how to name people:

```tsx
<PeopleProvider me={userId} source={{ names: (ids) => …, list: () => … }}>…</PeopleProvider>
// in a module
const me = useMe();                                   // undefined when the app doesn't say
<PersonName id={note.authorId} you={t("you")} />      // batched lookups, "#7" until known
const everyone = usePeople();                          // for pickers; undefined without `list`
```

- **With the built-in IAM** nothing to wire: `<IamAccess>` provides it over
  `iam:people`, a query every logged-in user may call (it works while
  locked). It returns names only, never emails, and only of the people
  policies let the caller see, plus themselves: each account is a record
  `iam:person/<id>` with attributes `iam:orgs` (orgs where they have IAM org
  roles, plus what `createIam({ people: { orgsOf } })` adds, e.g. the orgs
  module's memberships) and `iam:roles` (their roles everywhere). Without
  `ids` it lists everyone visible whose account isn't disabled.
  - Managed policies: `PeopleDirectory` (everyone; the starter `member`
    role has it) and `PeopleInMyOrg` (`{ "iam:orgs": "${org.id}" }`, for
    orgs that are separate companies). Custom ones work too, e.g.
    `{ "iam:roles": "trainer" }` to see the trainers.
- Lookups made in the same tick go out as one `names` call and are cached
  for five minutes (TanStack Query keys `["_people", …]`).
- Modules must work without a provider: show `#id`, and when `useMe()` is
  undefined offer actions and let the server refuse.

### Module strings

Shared modules arrive translated. A web module brings its own
`@hakeee/i18n` catalog; the app picks the language and may reword
anything:

```tsx
const strings = defineCatalog("en", { nav: "Notes", empty: "No notes yet" }, { cs: { nav: "Poznámky", empty: "Zatím žádné poznámky" } });
const mod = webModule({ contract: notesContract, strings });

function NotesPage() {
  const t = mod.useT();                                 // keys typed from the catalog
  return <p>{t("empty")}</p>;
}
export default mod.define({ pages: { list: NotesPage }, nav: [{ label: (t) => t("nav"), to: notesContract.pages.list }] });

// the app
const host = createWebHost({ modules, baseUrl, strings: { notes: { cs: { nav: "Poznámky k lekcím" }, sv: { nav: "Anteckningar", empty: "…" } } } });
<LanguageProvider language={language}><ModuleHostProvider host={host}>…</ModuleHostProvider></LanguageProvider>
```

- The language comes from `@hakeee/i18n/react`'s `<LanguageProvider>`
  (an optional peer dependency, so the app and every module share one
  context). Missing keys fall back to the provider's fallbacks, the
  catalog's base language, then the key itself.
- App overrides replace single keys and can add a language the module
  doesn't ship. An override for a module that isn't installed, has no
  catalog, or lacks the key fails at startup, so a renamed key isn't
  silently ignored.
- `host.missingStrings(["cs", "en"])` lists what each module still lacks
  in the app's languages, counting overrides; an app test can require it
  to be `{}`. `host.strings(id)` is the merged catalog.
- Nav labels may be text or `(t) => t("key")`. `useNav()` returns them in
  the current language; `host.nav` holds the base-language text.
- Server-side text (emails, push) stays with the modules that send it
  (messaging templates per language); errors are codes, translated in the
  web part.

### Shared components

A module can offer UI to others, not just data hooks. Declare it in the
contract as `component<Props>()`. The web module implementing the contract
must provide it (`define({ components: { PersonPicker } })`, checked by
types and at boot). Others use it like this:

```tsx
<inbox.Component of={peopleContract.components.PersonPicker} prompt="Who is it?" onPick={...} />
// or, as a hook: const PersonPicker = inbox.useComponent(peopleContract.components.PersonPicker);
```

Props are typed from the contract either way. The element form is the
one to reach for in JSX. The hook returns a stable component (cached per
reference by the host), but lint rules can't know that.

The consumer depends on the contract, never on the provider's code, so the
provider stays swappable. Using a component of a contract you didn't
require is a type error. Each component renders inside its own error
boundary. If no installed web module implements it (e.g. a backend-only
install of that contract), it renders `null`. Type the implementation with
`ComponentPropsOf<typeof contract.components.X>`.

**Slot or component?** A slot is "everyone may add something here"; the
owner of the page decides where. A component is "here's a thing you can
put anywhere"; the consumer decides where, and there's exactly one
implementation.

### Observing

`host.observe(listener)` (or `useObservations(listener)` in a component)
hears what happens in this browser: every operation called through the
host (`{ type: "call", contractId, op, kind, ok }`) and every page shown
(`{ type: "page", contractId, page, href }`, the current one right away,
then each change). Never an operation's input or result. It's for modules
that learn how a person uses the app (attune) without every module
reporting to them. A listener that throws is logged and skipped.

### Knobs

A knob is a module's default that can differ per person (the view a page
opens on). The module declares its knobs with module-kit's `knobsQuery`
and reads one with `useKnob(contract, key, fallback, values)`; the app
(through attune's `AttuneProvider`) provides the values with
`<KnobsProvider source>`. Without a provider every knob is its fallback,
so modules never depend on whoever sets them. `knob.chose(value)` tells
the provider the person picked something themselves, which is how attune
notices a value worth proposing as their default.

## Live updates

Events marked `live: true` are pushed over a WebSocket
(`<prefix>/_live`) to **the emitting user's** open tabs:

- **Server:** on by default (needs `@fastify/websocket`; the host reuses an
  existing root registration if the app has one). With `requireCaller` the
  socket opens once logged in; without it, it needs an unlocked vault.
  - Each socket gets `{ type: "vault", unlocked }` when it connects and
    whenever that changes. With `vaultEvents` (vault-service's
    `sessionCache.onChange`) the change is pushed right away. Otherwise
    it's noticed at the next push or heartbeat (`live.heartbeatMs`,
    default 30 s).
  - Events and job updates go only to unlocked sockets, since they can
    carry decrypted content. A socket stays open across lock and unlock.
  - Set `live.origins`: browsers send cookies with WebSocket handshakes and
    CORS doesn't apply.
  - `ctx.emit(call, event, payload, { liveTo: [userIds] })` sends a `live: true`
    event to those people's tabs instead of the caller's: a notification for
    someone else refreshes their bell (the push module does this).
  - `live: "org"` sends an event to **everyone connected in the emitter's
    org** instead (the org each socket acts in comes from `orgs.resolve` when
    it connects; 0 without orgs), locked or not. It's for what the whole org
    sees, like a shared schedule: someone plans a session and everyone's
    schedule refetches. The payload must carry nothing private (usually
    `{}`); the refetch is authorized as usual. A `liveRelay` forwards these
    too.
- **Browser:** mount `<LiveConnection onVaultChange={...} />` once logged in
  (or where the vault is unlocked, without `requireCaller`). `onVaultChange`
  hears about locks and unlocks, e.g. to re-check vault state. An
  incoming event is validated against the contract, then the queries in
  its `invalidates` are refetched. That alone covers most live UI, with no
  code. For custom reactions use `mod.useLiveEvent(contract, "renamed",
  payload => ...)`, typed and visibility-checked. The client reconnects
  with backoff, and after a reconnect or an unlock it refetches every live
  contract's queries, since events may have been missed. `useLiveStatus()` reports
  the connection state.
  - The socket's org is fixed when it connects. An app that switches org in a
    tab calls `host.live.reconnect()` after the switch, and gives
    `createWebHost` a `liveUrl` function that says the new org (`?org=2`),
    asked anew at every connect. Without that the tab keeps hearing the old
    org until the socket happens to reconnect.
- Only events are pushed, never query results. A push says "this
  changed"; clients refetch through the normal validated RPC path.

## Background jobs

A module declares its job types and handles them in `setup`:

```ts
defineServerModule({
  id: "journal",
  jobs: { extract: z.object({ entryId: z.number() }) },
  setup(ctx) {
    ctx.jobs.handle("extract", async (call, { entryId }) => { ... });   // call = journal's own context
    ctx.on(journalContract, "entryCreated", (call, e) => ctx.jobs.enqueue(call, "extract", { entryId: e.id }));
  },
});
```

- **Queue:** one host-owned table, `__module_jobs`, created by
  `migrate()`. Payloads are encrypted with the module's own vault scope
  (context `job:<name>`), so they're as protected at rest as the module's
  tables. Enqueueing needs the caller's vault unlocked.
- **Private to the module:** job types aren't in the contract. Other
  modules trigger work through commands or events.
- **Runner:** `host.jobs.start({ pollMs })`, or `host.jobs.runDue()` in
  tests. Jobs run one at a time.
  - Tests with a fake clock give it to the host (`now: () => clock`, also
    `createTestHost`'s option), so a job a handler queues is due at the
    test's time, not the machine's.
  - If the job's session vault is locked, it runs with another unlocked
    session of the same person (`activeCallers`), whose vault scope is the
    same; with none, the job waits (deferred 30s, not counted as an
    attempt). A job queued before a logout runs at the next login.
  - Waiting is capped by time: a job that hasn't run `MAX_JOB_WAIT_MS` (14
    days) after it was queued fails for good (`waited-too-long`) and its
    payload is scrubbed, so a person who never comes back doesn't keep
    encrypted payloads around forever.
  - Failures retry with backoff (1s, 2s, 4s…) up to `maxAttempts`
    (default 3). Only the error's class name is stored, never its message,
    which could echo decrypted content.
  - `onJob` reports every outcome.
  - On start, jobs a crash left `running` are requeued.
- **Every declared job needs a handler**, checked at boot.
- **"Not now":** a handler throws `JobDeferredError(retryInMs)` when a
  dependency is down rather than the job being broken (an AI answering
  503, say). The job is requeued that much later without counting an
  attempt, so an outage doesn't use up its retries. It just waits, like a
  job waiting for an unlock, up to the same `MAX_JOB_WAIT_MS`. Plain errors still back off
  (2s, 4s, ...) and fail after `maxAttempts`.
- **`ctx.jobs.pendingCount(userId, name?)`**: how many of the module's jobs
  are queued or running, e.g. to skip a catch-up run while work is in
  flight.
- **Schedules:** `schedules: { nightly: { job: "sweep", everyMs: 86_400_000,
  payload } }`. Each user with an unlocked session (host option
  `activeCallers`, e.g. vault-service's `sessionCache.unlockedSessions()`)
  gets the job enqueued once per period, as themselves. Someone who isn't
  around catches up on their next unlock. Runs as part of the job runner's
  tick.
- **Visibility:** each module with jobs serves `GET /<module>/_jobs` (the
  caller's own recent jobs: name, status, attempts, error class; never
  payloads). The web side reads it with `mod.useJobs(contract)`. Every
  enqueue and outcome pushes a `{ type: "jobs", module }` live message, so
  that list refreshes by itself.

## Modules in other processes

Where a module runs is a composition choice. A host can install some
modules and reach others in another process, e.g. an AI module that has
to run where the GPU or Ollama is reachable. It all goes over one internal
channel:

```ts
// worker process: runs `ai` (and maybe some modules' jobs), serves it to the API
const worker = createServerHost({
  modules: [ai], db, live: false,
  internal: { secret },                                    // serve worker.internalRoutes
  liveRelay: { url: `${API}/internal/m`, secret },         // live events reach the browsers
  vaultFor: remote.vaultFor, prepareVault: remote.prepare, // vault-service createRemoteVault
  requireVault: () => undefined,
});
app.register(worker.internalRoutes, { prefix: "/internal/m" });

// API: journal requires aiContract; calls go over the wire, transparently
const api = createServerHost({
  modules: [journal], db, internal: { secret },
  remotes: [{ url: `${WORKER}/internal/m`, secret, contracts: [aiContract] }],
  ...
});
app.register(api.internalRoutes, { prefix: "/internal/m" });   // receives relayed live events
```

- **Remote providers count for composition.** A contract-only requirement
  is satisfied by a `remotes` entry, with the same version check. At call
  time the contract version travels in a header, and a mismatch is a 409
  rather than a misread.
- **Calls carry the caller.** The remote host builds the call context with
  *its own* vault scope for that session (`prepareVault` +
  `createRemoteVault`), so isolation holds across processes. Handler
  errors come back as `OperationError` with the same status; a locked vault
  comes back as `ModuleVaultLockedError`; validation runs on both ends.
- **`internalRoutes` is secret-gated** (constant-time comparison) and is
  meant for a private network. Mount it outside your cookie-auth routes.
- **Jobs in another process:** a host only claims jobs of the modules it
  installs, so a worker can run a subset. Only **named scopes** cross
  processes; `call.legacy` throws in a worker, so jobs over pre-scope data
  stay in the API process. Run each module's jobs in one process only,
  because crash recovery requeues `running` jobs of the modules a runner
  hosts.
- **Not yet:** events from one process reaching *subscriber modules* in
  another. Only the live push to browsers is relayed.

## Authorization and IAM

Every operation is an **action**: `module:operation` (`notes:list`,
`notes:create`). Jobs are `module:job`, and a contract can declare extra
`actions` for custom routes or pages. `host.actions()` lists them all.

- **Enforcement is in the host.** With the `authorize(caller, action)` host
  option, every operation call is checked as the calling user: from the
  browser, in-process from another module, and over the internal channel.
  Every job run is checked too, at run time, so revoking access stops queued
  work. A denied call is an `OperationError(403)`. Without the option,
  everything is allowed (Ebba). Worker processes need the same `authorize`.
  - Strict means transitive: if a page's module calls `people.labels` for
    you, you need `people:labels` too. Wildcards make this manageable.
- **Browser:** `<AccessProvider can ready>` feeds `useCan(action)`,
  `<IfCan>`, the nav (items whose page has a denied `action` drop out) and
  `<RouterOutlet forbidden>`. Denied queries pause instead of failing. This
  is UX only; the server decides.
- **Built-in IAM** (`@hakeee/module-host/iam`, `/iam/server`, `/iam/web`)
  is an optional module, modeled on AWS IAM:
  - Users get roles, roles get policies. A policy is
    `{ version: 1, statements: [{ effect, actions, notActions?, kind?, resources? }] }`.
    Wildcards work anywhere and matching is case-insensitive. An explicit
    deny beats any allow, and anything not allowed is denied.
  - `kind: "query" | "command"` narrows a statement to reads or writes.
  - **`when` (step-up auth):** a statement may require caller facts — the login
    completed a second factor (`mfa`), the email was proved (`emailVerified`), or
    completed within N minutes (`authWithinMinutes`) — and applies only while they
    hold. Facts ride on `Caller.auth`, stamped by the app's auth wiring
    (vault-service's `requireCaller`/`requireVault`); unstamped facts never match,
    so a `when` allow is fail-closed and a `when` deny bites only while stale.
    Jobs carry the facts captured at enqueue. Root is exempt, as with everything.
  - **Time-bound assignments:** `iam_user_role`/`iam_org_role` carry an optional
    `until`; expired grants stop contributing statements (manual roles only —
    the IdP can't expire them, so they aren't pushed there). Resolved statements
    are cached per user for `statementsCacheMs` (default 30s; local changes
    clear instantly), so an expiry may lag by up to that TTL.
  - **Records.** `resources` (`clients:client/42`, `clients:client/*`) and
    `conditions` (`{ "clients:trainers": "${user.id}" }`) scope a statement
    to some records. A contract declares its record types
    (`resources: { client: { attributes: ["trainers"] } }`), an operation
    that checks records says `resource: "client"`, and its handler checks
    each one with `ctx.can(call, action, contract.resources.client.of(id,
    attributes))` or `ctx.filter(...)`, redacting rather than failing where
    a record appears inside something else.
    - For the operation itself, a scoped *allow* lets a record-checking
      operation run; on any other operation scoped statements are ignored,
      so they can't open up code that doesn't check records, and a scoped
      deny never blocks a whole operation.
    - A condition matches when any attribute value equals any listed value;
      all conditions must match; a missing attribute never matches.
      Variables: `${user.id}` (the caller) and `${org.id}` (the org the call
      acts in; outside an org such a statement never applies). Saving a
      policy rejects statements that could never match.
    - `iam.resources` lists record types for editors; `iam.actions` marks
      record-checking actions. The browser's `useCan` answers for the
      operation only; record checks are the server's.
  - Managed policies: AdministratorAccess (`*`), ReadOnlyAccess (every
    query except IAM's), PeopleDirectory and PeopleInMyOrg (see "People").
    Starter roles `admin` and `member` (ReadOnlyAccess + PeopleDirectory)
    are created on a fresh install and are ordinary data afterwards.
  - Root is the first account (or `rootEmail`) and is always allowed
    everything. `iam:myAccess` is always allowed, and so is running
    `iam:people` (its records are checked one by one).
  - **Root is a singleton, deliberately.** One `iam_root` row; root can't be
    disabled, erased, re-roled or have its second factor reset through the
    API (that reset is a server-side CLI action, so a stolen admin session
    can't strip root's second factor). More admins get `AdministratorAccess`
    — which a deny can still constrain, unlike root. Recovery from a lost
    root is a database edit on the server, like a CLI reset.
  - IAM's tables are plain data (checked while locked, edited by admins for
    others). Its reads are `vault: false`; its changes need an unlocked vault,
    so a stolen cookie can't grant itself access.
  - Apps can add their own managed policies (`policies`, kept matching the
    code on every boot, not editable in the UI) and replace the starter
    roles (`starterRoles`, fresh installs only, policies must be managed),
    e.g. an `admin` role without IAM rights.
  - `createIam({ accounts, rootEmail?, defaultRoles?, policies?, starterRoles?, oidc?, invites? })` returns
    `{ module, authorize, onLogin }`. `accounts` is vault-service's
    `createAccountStore(db)`, minus `create` (password accounts) for OIDC.
  - **Invites:** with `accounts.invite` and `invites: { link(token), send? }`,
    `iam:createUser` without a password creates the account with no login and
    a one-time link; `iam:invite` makes a new link, `iam:revokeInvite` cancels
    it. `send` emails the link as the admin (the app's mail module); without
    it, or when it fails, the admin is shown the link once to pass on.
    `users` reports `login`, `mfa` and the latest `invite`'s state.
  - **Roles at the IdP:** with `oidc` and `accounts.setIdpRoles`, roles picked
    in the admin UI (invite, `setUserRoles`) are granted at the IdP (each IAM
    role through the first IdP role mapping to it; unmapped roles are refused)
    and stored as source `oidc`, replacing manual ones. The next login's
    claims still decide. Accounts without an IdP login keep manual roles.
  - `onLogin` (from vault-service's `createAuthRoutes`) maps IdP roles to
    IAM roles at each login (`oidc.roleMap`; the Zitadel roles claim by
    default) and gives signups `defaultRoles`.
  - `/m` answers unexpected errors with a bare 500 (`internal error`, the
    details go to `logError`), and operation names from the URL are looked
    up without the prototype (`/rpc/constructor` is a 404).
  - The web part is headless (`<IamAccess>`, `useRefreshAccess`). Apps build
    the admin pages for `iamContract.pages` themselves, like they build
    their auth screens.
  - Admin actions on other accounts: `iam:disableUser` / `enableUser`,
    `iam:resetPassword` (login password only; a vault passphrase can't be
    reset), `iam:revokeSessions`, `iam:resetMfa` (their second factors; not
    your own). They never apply to root, and you can't
    disable yourself. Each needs the matching `accounts` method
    (vault-service's account store has them all).
  - **Self-service actions** (kind `self-service`, passed to the host as
    `extraActions`, e.g. vault-service's `SELF_SERVICE_ACTIONS`) are allowed
    unless a policy explicitly denies them, so people can manage their own
    security by default. Pass the same `authorize` to vault-service's routes.
    `myAccess.selfService` tells the UI which are denied
    (`useAccessState` / `useCan`).
  - Permissions decide what someone may *do*. They can't open another
    user's vault: encrypted data stays readable only by its owner, root
    included.
  - **Audit trail**: the host's `onOperation(event)` hears about every
    operation a browser calls, after it ran: `{ caller, action, kind,
    input, outcome, status, ip }`, outcome `ok` / `denied` / `invalid` /
    `not-found` / `error`. Refusals before the operation (401, 423) and
    in-process calls between modules aren't reported. `input` is the raw
    body: keep ids from it, never all of it. Storing the events is the
    app's business. Invites made without a name get the email's local part
    (`nameFromEmail`), never the address.

## Server kit

`@hakeee/module-host/kit` is the hardening every app's API needs, from
HodyPesTracker's security audits: `hardenApp` (cross-site guard for anything
but GET/HEAD/OPTIONS from a foreign `Origin`, open prefixes like `/p/` aside;
nosniff, no referrer, no framing, a deny-all CSP, HSTS on https; its onSend
hook isn't async, and an app's own mustn't be either: Fastify takes a reply as
sent only once it's written, so an async one, slowed further by @fastify/otel,
lets a handler that answered without `return reply` answer twice and a hook's
refusal go on to the route),
`sessionCookie` (`__Host-session` on https, Lax), `trustProxy` / `webOrigins` /
`cookieSecure` / `listenHost` from the environment, `requestLogger` (secret
links masked), `logUserIds`, `closeOnSignals` (PID 1 in a container), and
`productionProblems` (returns the list of unsafe production settings —
call it at boot and abort on a non-empty list; it does not enforce by
itself, and it checks env names, not constructed config). It requires
`MFA_REQUIRED=all` unless the app passes `mfaOptional: true`: two-step login
left to each person, which only the app can decide.

## Audit trail

`@hakeee/module-host/audit/server`'s `createAudit()` is a built-in module
(`audit_event`, the `audit` contract) plus its writers: `onOperation` for the
host (every command a browser calls, every refusal, and the reads listed in
`sensitiveQueries`), `onAuth` for vault-service's `onAudit` (logins, second
factors, the vault), and `record` for anything else (server commands as
`cli:...`). Only ids and the `namedFields` per action go in (`describeInput`),
never contents. Writing isn't an operation, so nothing can call it and IAM
doesn't gate it; a failed write is logged. Events older than `retentionDays`
(90) are pruned hourly. With orgs, events carry the call's `orgId`, and a call
acting in an org reads only that org's (every org's and the install-wide ones
need `audit:allOrgs`). Its first migration is HodyPesTracker's, so that app's
existing trail is taken over as is.

## Telemetry

The host traces itself through `@opentelemetry/api` only (`src/server/telemetry.ts`), so
it costs nothing until the app starts an SDK. Apps do that with one import,
`node --import @hakeee/otel/register` (libs/otel), which does nothing unless an OTLP
endpoint is set; devhost sets one for every dev server (Lantern, `~/repos/lantern`).

- **Spans.** `<contract>.<op>` per operation (in-process calls too), with `hakeee.module`,
  `hakeee.contract`, `hakeee.operation`, `hakeee.operation.kind`, `hakeee.org.id`, the
  session's label and `hakeee.outcome` (`ok`, `denied`, `invalid`, `not-found`, `locked`,
  `error`). `<contract>.<event> → <module>` per event subscriber. `job <module>.<name>`
  (consumer) per job run, under the trace that queued it: the job row keeps its
  `traceparent` (`trace_parent` column), and the run links back to it.
- **Never in a span:** an operation's input or result, an event's payload, a job's
  payload, or an error's message, except an `OperationError`'s, which the caller sees
  anyway. Refusals (4xx) set only their status. Real failures set `error.type` and the
  `exception.*` attributes (stack frames without the message line), on the span itself
  rather than as span events, which OpenTelemetry is deprecating. The caller's user id
  goes in only with `telemetry: { userIds: true }`.
- **Console lines and failures.** `@hakeee/otel`'s register also installs a console bridge: every
  `console.*` line becomes an OTLP log record on the active span (with `exception.*` attributes
  when an argument is an error), while still printing as before. So an unexpected operation
  failure (5xx) is logged by the host once, inside its span (`logError`), and the line — stack
  included — belongs to the trace; refusals (4xx) are not logged. The route error handlers log
  through the same once-only path, so one failure is said once.
- **App state and baggage.** An app tells telemetry the state its instance is in with
  `@hakeee/otel`'s `telemetryState.set({ "session.logged_in": true, "vault.unlocked": false })`:
  a tab's or a process's current values, stamped as `app.*` attributes on every span it starts
  (and on bridged console lines). The browser also sends them as W3C baggage on its calls to
  its own server, whose spans record them as `client.app.*`: what the client said, never a
  reason to allow anything, and kept apart from what the server knows. Only `app.*` entries are
  taken in (16 at most, values cut to 128 characters), and a server passes neither its callers'
  state nor, unless `OTEL_HAKEEE_PROPAGATE_STATE=true`, its own on to other processes: its
  outgoing calls mostly go to other parties. A sampler adds the attributes: span processors
  given to NodeSDK would replace the exporters it builds from `OTEL_*`. Coarse values only
  (yes/no, a mode, a language), never ids or anything personal: it travels in a header and is
  kept with every span. The relay lets a yes/no through even when its key sounds like a
  credential (`session`). Lantern offers every `app.*`/`client.app.*` key it finds as a
  one-click filter and a group-by.
- **Metrics.** `hakeee.operation.duration` (seconds, by contract, operation, kind and
  outcome) and `hakeee.job.runs` (by module, job and outcome).
- **Other processes.** Calls to `remotes` use `fetch`, so the SDK's undici and HTTP
  instrumentations carry `traceparent` across: nothing in the host does it by hand.
- **Fastify.** Route plugins are named `module-host:<module>` (and `:public`), so traces
  and logs show the module rather than the plugin's source text.
- **SQLite.** A client span per statement run on the host's connection (every module's
  drizzle queries), named by its summary (`SELECT notes_note`), with `db.system.name`
  sqlite; only inside an existing span, so the job runner's polling stays out. Never
  parameters, and SQL text only as the summary. `telemetry: { queries: false }` turns it off.
- **Model calls** are traced in libs/ai (`traceProvider`, applied by the ai module): a
  `chat <model>` client span after the GenAI conventions, tokens and timings, never text.
- **Browser.** The web host gives every call a client span (`<contract>.<op>`, or
  `<METHOD> <path>` without the query for `get`/`post`) with `hakeee.page` (contract and
  page name, never the href) and the response status, and sends `traceparent`, so the
  server's spans continue the browser's trace. API only, as on the server: apps start the
  web SDK with `@hakeee/otel/web` (`startWebTelemetry({ url })`) and mount
  `@hakeee/otel/relay` on their API behind their login (the demo: `/m/_otel`).

## Organizations

Optional: an app with several organizations (companies, each with its own
data) passes the host `orgs`. Without it nothing below applies, and calls
carry no org.

- **`call.orgId`.** `orgs.resolve(request, caller)` returns the org a browser
  request acts in, e.g. from a header the web app sends when someone switches,
  checked against the caller's memberships (the app keeps those); `undefined`
  for none, or throw an `OperationError` to refuse (the request gets that
  status). It's never read from an operation's input. Every call made on that
  request's behalf carries it: the handler's `call`, in-process calls, events
  (subscribers get the emitter's `orgId`), jobs (stored with the job), privacy
  runs, `authorize` and `onOperation`. Schedules run per user without an org;
  a module that needs per-org work loops over the orgs itself.
- **Every table has `org_id`.** At boot, each module table must have an
  `org_id` column unless the module lists it in `globalTables` (or the host
  in `orgs.globalTables`): tables every org shares, like the orgs themselves
  or an install's keys. Child rows carry their own `org_id` too, so no query
  depends on a join to stay inside one org. Handlers filter by `call.orgId`.
- **Roles per org.** IAM's `iam_user_role` grants apply in every org;
  `iam_org_role` (`setOrgRoles`, `orgRoles`) adds roles for calls acting in
  one org. Root is global. Roles and policies are defined once per install.

## Rules that aren't enforced by types (yet)

- Don't import another module's `server`/`web` internals. Package
  `exports` only expose the entry points, so in practice the module object
  is all you can reach.
- A module touches only its own tables through `ctx.db`. The boot check
  covers ownership and foreign keys, not every query.

## Running linked (unpublished) repos

Repos consumed via `link:` each install their own devDependencies. Two
consequences:

- **Pin peer devDependencies to the app's exact versions** (fastify, react,
  @types/react, react-query, drizzle-orm, better-sqlite3). Interface types
  like Fastify's only clash when versions differ.
- **Declare the app's database type** via `Register`. Drizzle's types are
  classes, which never match across copies, even at the same version:

  ```ts
  declare module "@hakeee/module-host/server" {
    interface Register { db: BetterSQLite3Database<any> }
  }
  ```

  The app's Vite config must also `dedupe` react, react-dom and
  @tanstack/react-query.

Publishing the packages, with real peer dependencies, makes the first
point go away.
