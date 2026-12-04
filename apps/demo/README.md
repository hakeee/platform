# Platform demo

Every `@hakeee/ui` component and every module's web part, running against a real module-host server with a
made-up dog training company: two studios, five people with different roles. Documentation to read and
inspiration for real pages.

```bash
pnpm demo          # from the repo root: API on :5180, web on http://localhost:5190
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
  model unless the API starts with `OLLAMA_URL` (and `OLLAMA_MODEL`). Push works in a real browser on
  localhost: the service worker is `public/sw.js`.

When you add a ui component or a module web part, add it here too.
