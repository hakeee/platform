# platform

The shared platform for the owner's apps: the module host, auth and vault, UI, and the libraries and
modules built on them. One repo, separately released packages.

| Package | What |
|---|---|
| `@hakeee/module-host` | Features as modules with typed contracts: server host, web host, router, live updates, jobs, IAM |
| `@hakeee/vault-service` | Users, login (none / single / OIDC), sessions, per-user encrypted vault |
| `@hakeee/vault-service-react` | Headless React hooks for login and the vault |
| `@hakeee/ui` | React components and the ready-made platform screens (login, unlock, security, access) |
| `@hakeee/i18n` | Typed message catalogs, translated fields, languages as data, locale formatting |
| `@hakeee/business` | Money, VAT by date, IBAN, document numbering; CZ, SK, SE profiles and the EU EPC QR code |
| `@hakeee/export` | CSV, Excel and PDF from one table model; CSV parsing for imports |
| `@hakeee/schedule` | Recurrence, terms with breaks, rotas, clashes, free slots, time zones |
| `@hakeee/ai` | AI providers (Ollama, OpenAI-compatible) behind consent, timeouts, redaction and usage events |
| `@hakeee/module-orgs` | Organizations, divisions, memberships |
| `@hakeee/module-snippets` | Org and shared libraries of reusable texts |
| `@hakeee/module-notes` | Private (encrypted), staff and client notes on any record |
| `@hakeee/module-tasks` | Projects, kanban boards, subtasks, Excel/CSV import |
| `@hakeee/module-files` | File storage by hash, links to records, quotas |
| `@hakeee/module-messaging` | Email outbox with templates per language and org, retries |
| `@hakeee/module-calendar` | ICS links each person arranges from the app's sources, behind secret addresses |
| `@hakeee/module-push` | Web Push |
| `@hakeee/module-rules` | Automation: every module's events, dates and schedules → conditions → chained actions |
| `@hakeee/module-ai` | AI drafting per org with recorded consent and a usage log |
| `@hakeee/module-attune` | The app learns each person's habits and proposes pins, defaults and hiding what they never use; nothing changes unasked |
| `@hakeee/module-capture` | A thought inbox that works offline and locked: sealed on the device, opened on unlock |
| `@hakeee/module-collections` | Each person's own lists with fields as data, encrypted with their vault |

Contracts are also published as JSON Schema (`schemas/`), so services in other languages can call them.

See `AGENTS.md` for how the repo works. MIT licensed.
