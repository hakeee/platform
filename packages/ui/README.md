# @hakeee/ui

A shared React component library on top of [shadcn/ui](https://ui.shadcn.com/)
conventions and Tailwind v4, so Ebba and HodyPesTracker (and whatever's next)
don't each grow their own ad-hoc buttons and modals.

Unlike shadcn's own CLI-driven "copy the source into your project" model,
this ships as a real compiled package - `import { Button } from "@hakeee/ui"`,
plus one stylesheet import. That trade-off (simpler to consume, update once
instead of N times; less "every project can tweak its own copy") was a
deliberate choice, not an accident - see the repo this was split out of if
you want the reasoning.

## Installing

Not on npm. Each `v*` tag builds release tarballs on GitHub; depend on the release URL:

```json
"@hakeee/ui": "https://github.com/hakeee/ui/releases/download/v0.1.0/hakeee-ui-0.1.0.tgz"
```

Apps that work on this repo alongside install it from a sibling checkout instead (`link:`). Either
way `exports` point at `dist/` (there's no `development` condition): build it after changing it.

`dist/` keeps one file per source file, its dependencies stay imports, and `sideEffects` says only the
CSS and `theme.js` do anything on import. So an app's bundler keeps only the components a page
imports: HodnyPes's public booking page takes a button and an alert, not the BlockEditor or the
DataTable.

## Using it

```ts
import { Button, Dialog, DialogContent, DialogTitle } from "@hakeee/ui";
import "@hakeee/ui/style.css";
```

That's it - no Tailwind config needed in the consuming app for this
package's own classes; the stylesheet is pre-compiled. If the consuming
app also uses Tailwind for its own styling, the two coexist fine as
separate stylesheets.

## What's here (v0.1)

`Button`, `Input`, `Card` (+ `CardHeader`/`Title`/`Description`/`Content`/
`Footer`), `Badge`, `Alert` (+ `AlertTitle`/`AlertDescription`; `Problem`, an error box that is only there while it has something to say;
`LoadProblems` is in `@hakeee/ui/query`, see below), `Dialog`
(+ `DialogTrigger`/`Content`/`Header`/`Footer`/`Title`/`Description`) -
chosen because both consumer apps' _existing_ screens already use
something shaped exactly like these, not from shadcn's full catalog.

Since then, also `Label`, `Checkbox`, `Select`, `Tabs`, `Table`, `Textarea`,
theming (`ThemeToggle`, `PaletteSelect`, `configureTheme`), and the
phone-first pieces HodyPesTracker v2 needed:

- `Sheet` (bottom drawer on phones, centred dialog from `sm` up),
  `ConfirmProvider` / `useConfirm()` (themed `window.confirm`, promise-based)
- Form bits: `Field` (label + hint/error wired to the control),
  `NumberInput` (select-all on focus, numeric keyboard, decimal comma,
  optional steppers and suffix), `SegmentedControl`, `ChoiceTile` (big
  tappable option), `SavedBadge` + `useSavedFlash`
- `MonthGrid` (Monday-first month calendar, you render each day's content),
  `DateRangePicker` (from/to with presets), `StatTile`, `EmptyState`
- Helpers: `formatMoney`, `formatHours`, and local-calendar ISO date maths
  (`todayIso`, `addDays`, `startOfWeek`, `startOfMonth`, `endOfMonth`,
  `addMonths`, `formatDate`): never `toISOString()`, which is yesterday
  after midnight in Europe

For dashboards over live systems (TopoLab first; Mernel's admin pages fit too):

- `LogView`: a log tail with follow (pinned to the newest line until you
  scroll up), a filter, timestamps, sources, and an error tone for stderr
- `StatusBadge`: a status in a tone (`ok`, `warn`, `error`, `busy`, `idle`),
  as a dot and label, or `variant="pill"` for the tinted badge look
- `EmbedFrame`: another app's page in an iframe, with reload and "open in tab"
- No-React helpers in `src/lib`: `fetchJson` + `ProblemError` (JSON over
  fetch, RFC 7807 problem details with their `errors` list, both
  `[{path, message}]` and ASP.NET's `{field: [messages]}`), and
  `createReconnectingSocket` + `websocketUrl` (a JSON WebSocket with backoff
  and an `onOpen` hook for resubscribing)

## Ready-made platform screens

Optional entries for apps on the self-hosted platform (vault-service +
module-host). They need `@hakeee/vault-service-react`, `@hakeee/module-host`,
`@tanstack/react-query` and `@hakeee/i18n`, which are optional peers: the core
entry never loads them.

- **`@hakeee/ui/query`** (react-query and i18n only): `LoadProblems`, mounted once above the pages, a warning with Try
  again while any query on screen failed on the way (network, 5xx, 408, 429), so missing data doesn't pass for no data;
  `retryFailedLoads` is the matching QueryClient `retry`, and `failedToLoad` tells such a failure from a refusal.

- **`@hakeee/ui/auth`**:
  - `PlatformApp` is a whole app frame: the login gate, the shell (module
    nav, Lock/Unlock, Log out), the unlock dialog, the live socket, and
    module-host IAM if you pass `iam`. `mobileNav` turns the nav into a
    bottom tab bar on phones (the first nav entries, with their `icon`, plus
    a "More" sheet); `askForPassphrase={false}` stops the first-run
    passphrase prompt for apps that work without the vault, and
    `vaultFor="iam:createUser"` shows Lock and Unlock only to people who may
    do that (`SecurityPage` follows it).
  - The pieces: `LoginScreen` (shows an OIDC `login_error`; offers "Create an account"
    where signup is open),
    `UnlockProvider` / `useUnlock` / `LockedNotice`, `SecurityPage`
    (two-step login, passkeys, recovery key, vault passphrase, login
    password) and its cards.
  - The screens are in English and Czech (`src/auth/text.ts`, the English text is the key) and follow the app's
    `<LanguageProvider>` from `@hakeee/i18n/react`; without one, English. `@hakeee/i18n` is a peer.
  - `PlatformApp shell={(account) => …}` draws your own frame (header, nav,
    `<RouterOutlet>`) instead of the built-in one, and keeps the login gate,
    invites, unlock dialog and live connection. `account` has `unlocked`,
    `unlock()`, `lock()` and `logOut()` for your account menu.
  - Two-step login (vault-service `mfa`): `PlatformApp` shows
    `MfaVerifyScreen` after the password, or `MfaSetupScreen` when a factor
    is required and missing (authenticator app with a QR code, or a login
    passkey; recovery codes shown once). `TwoStepLoginCard` on the Security
    page manages factors (each change asks for the login password) and
    hides itself without `mfa` on the server.
  - Invites: a page at `…/invite/<token>` shows `InviteScreen` instead of the
    app: set a password (single) or continue to the IdP (OIDC). Static
    hosting must serve `index.html` for that path.
  - Email links (vault-service `emailTokens`): `…/reset-password/<token>`,
    `…/verify-email/<token>`, `…/change-email/<token>` and
    `…/email-login/<token>` show `ResetPasswordScreen` / `VerifyEmailScreen` /
    `EmailChangeScreen` / `EmailLoginScreen` instead of the app, like invites.
    The login page has "Forgot your password?" (reset link, or a passwordless
    sign-in link instead) and the Security page an Email card (verify, change).
- **`@hakeee/ui/access`**: `accessWeb`, the admin pages for module-host's
  built-in IAM (Users, Roles, Policies). Users invites people when IAM has
  `invites` (status, new link, revoke), resets two-step login, and adds devices (service accounts: a token, no login). Install it in
  `createWebHost({ modules })`.

```tsx
import { PlatformApp } from "@hakeee/ui/auth";
import { accessWeb } from "@hakeee/ui/access";

const host = createWebHost({ modules: [homeWeb, accessWeb], baseUrl });
<QueryClientProvider client={queryClient}>
  <VaultServiceProvider baseUrl={api}>
    <PlatformApp host={host} title="My app" iam securityPage={homeContract.pages.security} />
  </VaultServiceProvider>
</QueryClientProvider>;
```

The platform packages stay external in the build, so the screens share
the app's single copy of each. Their React contexts only work that way.

## What's next

See `ROADMAP.md` - HodyPesTracker integration, then Ebba's Tailwind
migration, in that order (lower-risk consumer first).

## License

MIT, see [LICENSE](./LICENSE).

## What agents need to know

components and platform screens (vite build; declarations from tsc); palettes (Fern & Clay, Moss, Ember) and swatch colours in its CSS; planner parts from HodyPesTracker (Timeline, editable like a calendar with onBarChange/onCreate; AvailabilityGrid, WeekGrid, AgendaList, DateNavigator, MonthGrid; Timeline `links` draw what waits for what); TraceWaterfall (a trace's spans under their parents, foldable, by service); TimeSeriesChart (stacked columns over time, tooltip, table, `onSelect` to zoom), Sparkline and ServiceMap (who calls whom in columns by call depth, labels only where they fit), in chart tokens (`--chart-1`, `--chart-critical`, checked for colour blindness and contrast in light and dark); DataTable (TanStack Table + virtual rows: sort, filters, resize, reorder, hide, pin, selection, row actions; kept as an import in dist, see vite.config.ts), Popover, DropdownMenu; BlockEditor (Notion-style blocks: / menu, markdown shortcuts, [[ page links, nesting, toggles, drag; `marks` and `onActiveChange` for several people writing at once); FormFields and FormFieldsEditor (forms as data), QrCode, Toast (ToastProvider, useToast: a no-op without a provider)

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)
