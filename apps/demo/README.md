# Platform demo

Every `@hakeee/ui` component and every module's web part, running against a real module-host server with a
made-up dog training company: two studios, five people with different roles. Documentation to read and
inspiration for real pages.

```bash
pnpm demo          # from the repo root: API on :5180, web on http://localhost:5190
PORT=5300 pnpm demo   # web on 5300, API on 5301 (devhost sets PORT and DEVHOST_URL, the web origin)
```

- **Start** explains the demo; **UI components** (`/ui`) shows each component with its variants and code;
  **Modules** (`/modules`) says what each module offers and how to install it; **Clients** shows an app page
  composed from module components (notes, files, emails, snippets, AI drafts); **Settings** has push and
  calendar subscriptions. The menu's *Modules* section is the modules' own pages.
- **You are** (top bar) switches person. Hana is root, Jan admin, Tereza staff, Petr a viewer who sees only his
  studio's people, Eva staff in the other studio. Pages and buttons follow their IAM permissions, and the
  server checks every call.
- No login: the switcher sets the `demo_user` and `demo_org` cookies, and every vault is unlocked. The
  database is in memory, so restarting the API resets it (`server/seed.ts`). Never deploy this.
- Emails go nowhere (logged by the API); addresses at `bounce.example` fail, to show retries. The AI is a fake
  model (it only quotes the knowledge base) unless the API starts with a real one: `LLM_URL` for a local server
  speaking the OpenAI API (`LLM_URL=http://localhost:8000 LLM_MODEL=qwen3.6-colibri pnpm demo` for colibri,
  or llama.cpp, LM Studio), or `OLLAMA_URL` (`OLLAMA_MODEL`, default `qwen3.5:4b`; `OLLAMA_THINK=1` to let a
  reasoning model think first). Push works in a real browser on
  localhost: the service worker is `public/sw.js`.

When you add a ui component or a module web part, add it here too.

## What agents need to know

every ui component and module web part against a real server with seeded data (`pnpm demo`, http://localhost:5190; `PORT` moves it, the API takes the next port); documentation and inspiration for real pages. Add new components and module parts to it (private)

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)
