# platform

Shared libraries and modules for apps built on [module-host](https://github.com/hakeee/module-host) and
[vault-service](https://github.com/hakeee/vault-service).

| Package | What |
|---|---|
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
| `@hakeee/module-calendar` | ICS feeds behind secret links |
| `@hakeee/module-push` | Web Push |
| `@hakeee/module-rules` | Event → condition → action automation |
| `@hakeee/module-ai` | AI drafting per org with recorded consent and a usage log |

Contracts are also published as JSON Schema (`schemas/`), so services in other languages can call them.

See `AGENTS.md` for how the repo works. MIT licensed.
