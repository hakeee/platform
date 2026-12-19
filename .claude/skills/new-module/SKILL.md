---
name: new-module
description: Add a new module to the platform (modules/<name>) the way every module is built - contract, org-scoped schema and migrations, server with privacy hooks and declared actions, a web part with en/cs strings, tests, a place in the demo, AGENTS.md. Use when asked for a new module or for a generic feature that needs its own tables.
---

# A new platform module

Model module: `modules/notes` (contract, schema, server, strings, web part, tests). Read its files next to each
step rather than inventing shapes. `packages/module-host/DESIGN.md` explains contracts, IAM, organizations,
privacy and module strings; read the parts you touch.

Before starting: is it generic? If it knows about lessons, trainers, invoices or dogs, it belongs in an app. What
varies goes in as options (templates, kinds, triggers, `access` for records it doesn't own).

## 1. Scaffold

```bash
scripts/new-module.sh <name> "<one sentence: what it keeps and for whom>"
nix-shell shell.nix --run "pnpm install"
```

It writes `package.json` (peers on the current module-host, `module-kit` and `@hakeee/testing`), tsconfigs,
`vitest.config.ts` and empty `src/{contract,schema,server,index}.ts`.

## 2. Contract (`src/contract.ts`)

- `defineContract` with zod inputs and outputs for every query and command; names are verbs and nouns of the domain.
- Declared actions (`<module>:<action>`) for anything a role might lack; reads usually need none.
- Events other modules or rules react to, with a payload schema.
- Records elsewhere are `type:id` strings (`client:4`), never another module's tables.
- If it holds records, it's a `lookup` source (`module-kit/records`); if it says something about a record, a
  `context` source; if it has events or dates, an `automation` source; numbers over time, a `metrics` source.
  See AGENTS.md (module-kit) and copy the declarations from a module that has them.

## 3. Schema (`src/schema.ts`) and migrations

- Every table has `org_id` (child rows too), or the module lists it in `globalTables`. `createTestHost` turns the
  org guard on, so a table without it fails every test.
- Table names `<module>_<thing>`; timestamps as the other modules store them; JSON columns with module-kit's `json`.
- Personal text that only its author may read: encrypt with the author's vault, like notes' private notes.

```bash
scripts/generate.sh <name>        # drizzle-kit: migrations/0000_*.sql
```

Read the generated SQL before going on (foreign keys, table rebuilds: `../web/AGENTS.md`).

## 4. Server (`src/server.ts`)

- `create<Name>Server(options)` returning `defineServerModule({ contract, schema, migrationsFolder, implement })`;
  options extend module-kit's `ModuleOptions`, `resolveOptions(options)` gives `orgOf` and `now`.
- Every query and command scopes by `orgOf(call)`. Not found and not allowed look the same (404).
- Privacy: `ctx.privacy.handle` exports and erases by subject (`user`, and the app's client ref type).
- Strings shown to people come from the app or the web part, never hardcoded server-side in one language
  (labels for rules and AI: `{ en, cs }`).

## 5. Web part (`src/web.tsx`, `src/strings.ts`)

- Pages are declared in the contract (`pages: { … }`, with their paths) and implemented in the web part:
  `const mod = webModule({ contract, strings })`, then
  `export const <name>Web = mod.define({ pages: { … }, components: { … }, nav: [{ label: (t) => t("nav"), to: contract.pages.x }] })`
  (modules/tasks/src/web.tsx, the end of the file). Strings are an `@hakeee/i18n` catalog in at least `en` and
  `cs`; components read them with `mod.useT()`.
- Components other modules show go in the contract's `components` and are shown with
  `<mod.Component of={contract.components.X} … />`, never imported.
- People: `useMe()`, `<PersonName>`, `usePeople()`; never emails. UI from `@hakeee/ui`.
- package.json: add `./strings` and `./web` to `exports` and `publishConfig.exports`, `@hakeee/ui`, `@hakeee/i18n`
  and react as optional peers, and their workspace versions as devDependencies (copy notes' package.json).

## 6. Tests

- `src/<name>.test.ts`: `createTestHost([create<Name>Server(…)], { authorize })`, `host.client(contract)`,
  calls as `as(user, org)`. Cover: org isolation (org 2 sees nothing of org 1), access refused, the privacy
  export and erase (through a coordinator module, as in notes), each event.
- `src/web.test.tsx`: `import "@hakeee/testing/web"` first, then `mountWeb(testHost, { serve, modules, path })`
  and `until`, `click`, `type`, `byLabel` (see notes' and tasks' web tests).

```bash
scripts/check.sh modules/<name>   # migrations up to date, tests, typecheck
```

## 7. The demo and the docs

- `apps/demo`: add the package to its `package.json`, the server module in `server/main.ts` (with seeded data in
  `server/seed.ts` if a page would be empty), the web module in `src/main.tsx`. Then look at it live:
  the `devhosts` tool with `dir` = the platform checkout gives the demo's host (usually `demo`); `check` with the
  new page's path shows the status, its output and any failures. If no demo runs, start one:
  `devhost -n demo -- nix-shell ../../shell.nix --run "pnpm dev"` from `apps/demo`, in the background.
- `modules/<name>/README.md` in the style of the others (what it keeps, its options, its components, which sources
  it is), and one line in AGENTS.md's `modules/` index.
- `pnpm schemas` (schemas/<name>.json), then `pnpm format`.

## 8. Before calling it done

```bash
nix-shell shell.nix --run "pnpm --filter @hakeee/module-<name> run typecheck && pnpm --filter @hakeee/module-<name> run test && pnpm --filter @hakeee/module-<name> run build"
nix-shell shell.nix --run "pnpm --filter @hakeee/demo run typecheck"
```

Test runs and typechecks reach Lantern as host `platform-checks` when OTEL_EXPORTER_OTLP_ENDPOINT is set: the
`checks` tool (repo `platform`) shows each package's newest run and whether it failed before your change too;
`errors platform-checks` shows what failed, with file, line, expected and actual. Commit as one change (`<name>: …`).
