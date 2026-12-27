# Review, 26 December 2026

A review of the platform and its apps (HodnyPes, Ebba, Lantern, v2) from five angles. ✔ marks a finding that was
reproduced on a throwaway server or in a browser; the rest come from reading the code. Paths are relative to `~/repos`.

- **Issues**: wrong results, lost data, holes, or things people trip over. Fixed one by one (the box is ticked when done).
- **Needs you**: things only the owner can do (publishing, creating repos).
- **Improvements**: design debts, not bugs. Later.
- **Unused**: parts no app uses. Kept, listed so it's known.

## Issues

### Money and data

- [x] **1. Each tab acts in the company the last switch chose.** ✔ The company lives only in the `org` cookie, so after
  switching in one tab, a client typed in another tab (still showing company 1) is saved in company 2.
  `HodnyPes/app/server/app.ts` (`orgFor`), `HodnyPes/app/src/Shell.tsx` (`useOrg`).
  Fix: each tab sends its company with every request (a header, `?org=` for the live socket); the cookie only seeds new
  tabs and downloads.
  Done: `HodnyPes/app/src/org.ts` keeps each tab's company (sessionStorage) and sends it as `x-org` on every request and `?org=` on the live socket; the server reads header, then query, then cookie. Covered by the server tests, not by a browser test of two tabs.
- [x] **2. Closing a month leaves unlogged work out without a word.** ✔ `closeMonth` checks only amounts waiting for a
  decision; a planned session nobody logged is simply missing, and the trainer then gets a 409.
  `HodnyPes/modules/ledger/src/server.ts` (`closeMonth`), `HodnyPes/app/src/Pay.tsx`.
  Fix: the ledger asks the app what's planned but not logged; closing refuses unless the admin confirms, and the page
  lists them first.
  Done: the ledger's `planned` option and `unlogged` query; `closeMonth` answers 409 unless `evenUnlogged`; Pay lists them and asks. Browser test `admin.e2e.ts`. The demo seed now logs the open training (it caught the seed closing a month with 3 unlogged).
- [x] **3. The Inbox forgets unlogged sessions after 7 days**, though the month stays open for weeks.
  `HodnyPes/app/src/workspace.tsx` (`useSessionItems`). Fix: look back over every open month.
  Done: `useOpenSince` looks back over every open month (at least 7 days).
- [x] **4. A place can be invoiced twice.** ✔ Removing a participant who is on an invoice and adding them again gives a new
  participant id, so the place looks unbilled. `HodnyPes/modules/invoicing/src/server.ts` (`placeRef`).
  Fix: a place is named by its run, client and dog, which stay the same.
  Done: `place:<run>~<client>~<dog>`, the old per-participant ref still recognised.
- [x] **5. An overpaid invoice never counts as paid.** ✔ Paying 2,901 on 2,900 leaves it "issued" with −1 due.
  `platform/modules/billing/src/server.ts` (`settle`). Fix: paid once payments reach the total.
  Done.
- [x] **6. Prices with VAT come out a haléř off.** ✔ For a VAT payer, invoicing turns the client's price into a price
  without VAT rounded to haléře, and VAT is then worked out upwards: 85 of 491 test prices end up 0.01 off (100 → 99.99),
  and some totals can't be reached that way at all. `HodnyPes/modules/invoicing/src/server.ts` (`lineOf`),
  `platform/libs/business/src/index.ts` (`totals`). Fix: lines may carry their price with VAT, and VAT is then worked out
  from that (downwards), so the total is exactly what the client was told.
  Done: `unitPriceWithVat` on billing lines, `totals` works VAT out downwards for them; the billing editor drops it when price or rate is edited. Schemas regenerated.
- [x] **7. Background jobs are dropped after 50 minutes of a locked vault**, though DESIGN.md says they wait for the
  unlock. ✔ 100 deferrals × 30 s, then the job fails for good; an AI outage is capped the same way (100 minutes in
  Ebba). Ebba's journal catches up by itself, its summaries don't. `platform/packages/module-host/src/server/jobs.ts`.
  Fix: wait by time (14 days), and run with another unlocked session of the same person when the one that queued it
  has ended.
  Done: `MAX_JOB_WAIT_MS` (14 days) instead of 100 deferrals, for `JobDeferredError` too; a job whose session ended runs with another unlocked session of the same person (`activeCallers`).

### Privacy and security

- [x] **8. An erased client stays in colleagues' notifications.** ✔ "Booking request: ‹name›" and handovers naming the
  client stay in staff inboxes; the push module has no client erasure, and the report doesn't mention them.
  `platform/modules/push/src/server.ts`. Fix: push erases notifications that name the client and lists near matches
  for review.
  Done: push erases the org's notifications naming the client in full, lists the rest for review. Browser test `admin.e2e.ts`.
- [x] **9. An erased trainer stays on sessions changed by hand.** ✔ Erasure takes them out of plans' rotas but not out
  of one session's own trainers. `HodnyPes/modules/planning/src/server.ts` (user `erase`).
  Done.
- [x] **10. The trainer role is "everything except".** ✔ `TrainerAccess` allows 121 of 169 commands, including
  `privacy:eraseUser`, `ledger:closeMonth` and `orgs:saveMember`. The handlers refuse them today, but one forgotten
  check in a new module is a hole. `HodnyPes/app/server/app.ts`. Fix: deny the administrative commands in the policy as
  well (defence in depth).
  Done: `TrainerAccess` also denies the administrative commands by name; `wiring.test.ts` checks the policy itself, and that a trainer's everyday commands stay allowed.
- [x] **11. The public booking page is expensive to serve.** ✔ It works out the whole schedule once per trainer (and
  names every session on the way): 47–69 ms with 60 weekly plans, 280 ms with 400, and one address may ask 120 times a
  minute. `HodnyPes/modules/booking/src/server.ts` (`openingsOf`), `HodnyPes/modules/planning/src/server.ts`
  (`sessionsIn`). Fix: one schedule for all trainers, session names worked out once per plan.
  Done: booking's `busy` takes everyone at once (one schedule), planning names sessions once per plan. 400 plans: 25 ms, was 280.

### Using the apps

- [x] **12. A failed load looks like no data.** ✔ The worst one. With the server failing, My pay says "CZK 0, No work
  this month" and Clients says "No clients yet". 1 of 28 page files looks at errors, and queries never retry.
  Fix: a banner whenever something didn't load ("what you see may be incomplete", Try again), retries for network
  failures and 5xx.
  Done: `LoadProblems` and `retryFailedLoads` in ui, mounted in HodnyPes's Shell and its QueryClient. Ebba and Lantern don't use them yet.
- [x] **13. Live updates stop after switching company** ✔, until the socket reconnects: it remembers the company it
  opened in. Fix: the socket reconnects in the new company.
  Done: `host.live.reconnect()` and `liveUrl` as a function.
- [x] **14. Browser pushes hold up the request that caused them**: sent one after another, with no timeout.
  `platform/modules/push/src/server.ts` (`notify`). Fix: in parallel, with a timeout.
  Done: 20 at a time, 10 s timeout each.
- [x] **15. The public booking page downloads the whole staff app** (1.47 MB, 421 KB compressed).
  `HodnyPes/app/src/main.tsx`. Fix: the booking page loads only what it shows.
  Done: `main.tsx` loads `bookEntry.tsx` or `staff.tsx`; ui's `dist/` is one file per module with `sideEffects`, so bundlers drop what a page doesn't use. Booking page 295 KB (94 KB compressed); the staff app is unchanged at 1.43 MB.
- [x] **16. English dates on the booking page are American** ✔ ("Mon, 1/4" for 4 January).
  `HodnyPes/app/src/Book.tsx`. Fix: the language's locale from `@hakeee/i18n`.
  Done: `localeOf`, also in the pay statement PDF.
- [x] **17. The shortcuts help and the phone's More sheet ignore Escape and don't take the keyboard focus.** ✔
  `HodnyPes/app/src/Shell.tsx`.
  Done: focus moves in and back, Tab stays inside, Escape closes. Browser tests.

### Running them

- [x] **18. Sending a lesson note hides what went wrong**: every failure becomes a 400 and nothing is logged.
  `HodnyPes/app/server/app.ts` (`sendLessonNote`). Fix: refusals keep their status, real failures are logged and a 500.
  Done.
- [x] **19. Ebba has no automatic backup.** The only copy in `Ebba/data/backups` is from 13 December; IMPLEMENTATION.md
  says the nightly backup isn't built. Fix: a daily checked copy of the database, the last 14 kept.
  Done: `Ebba/apps/api/src/backup.ts`, from 03:00, checked, the newest 14 kept, the first at start. Same disk as the database.
- [x] **20. Ebba's builds take whatever `../platform` is.** CI checks out the platform's newest master and the Docker
  build copies the sibling folder, so nobody can say which platform an image holds. Fix: the platform commit in a file
  (as HodnyPes keeps it in `flake.lock`); CI uses it, the build checks it.
  Done: `Ebba/PLATFORM_REV`, CI checks it out, the Docker build refuses another or a modified platform (`PLATFORM_HEAD=$(tools/platform-rev.sh head)`; `unchecked` to skip). Not tried in a real image build.
- [x] **21. Version numbers don't say what changed.** 27 of 37 released packages changed since their release but kept
  their version. Fix: a script that lists them (`scripts/unreleased.mjs`), run in CI as a reminder.
  Done: `pnpm unreleased` (`scripts/unreleased.mjs`), run in CI as notices.
- [x] **22. Browser tests miss flows people depend on**: closing a month, invoicing, erasing a client.
  `HodnyPes/app/e2e`.
  Done: `HodnyPes/app/e2e/admin.e2e.ts`: closing a month, invoicing a client's lessons, erasing a client, the Shell's dialogs.

## Needs you

- **Releases**: `pnpm unreleased` lists 30 of 39 packages changed since their release. They need new versions tagged
  and pushed, in its order, before v2 (the only app installing release tarballs) gets these fixes.
- **Ebba's first backup** is made when its API next starts (none in `BACKUP_DIR` yet). Copying the backups off the
  machine is still to set up.
- **Deploying Ebba** now needs `PLATFORM_HEAD=$(tools/platform-rev.sh head) podman-compose up -d --build`, with the platform
  at the pinned commit (or `PLATFORM_HEAD=unchecked`).
- **Lantern has no CI** yet (its tests and typecheck run only on rack-nix).

Done on 27 December: everything above is committed and pushed. HodnyPes's `flake.lock` and Ebba's `PLATFORM_REV` point
at the platform commit that has it. Lantern's repo is https://github.com/hakeee/lantern (private).

## Improvements (later)

- HodnyPes's `app.ts` reads other modules' tables with SQL (`orgs_member`, `orgs_org`, `iam_root`, `iam_user_role`,
  `iam_org_role`) because the platform has no "members of this org" or "admins of this org" query. Give orgs and IAM
  those queries.
- `createApp` in HodnyPes is ~800 lines and holds business logic (confirming a booking, the booking page's terms):
  move it into the modules or files of its own.
- HodnyPes built its own `booking` module instead of using the platform's `bookings`: the generic one was designed
  before an app needed it. Decide which one lives on.
- Which pages someone sees is decided twice: by IAM and by a hand-kept list in `HodnyPes/app/src/Shell.tsx`. Admin
  pages should declare their `action` in their contract, so the menu follows IAM by itself (trainers still see
  "Email templates", which they can't change).
- Module-host's cross-process support (`remotes`, `internalRoutes`, `liveRelay`, vault-service's `createRemoteVault`
  and `workerClient`) has tests but no user.

## Unused (kept)

Modules no app installs (HodnyPes, Ebba, Lantern, v2); only the demo shows them:

| Module | What it does |
|---|---|
| `bookings` | Bookings of rooms and equipment: capacity, opening hours, weekly repeats, a waitlist, clashes |
| `fields` | Custom fields per org on any kind of record |
| `forms` | Forms people build (intake, consent, feedback), filled in by staff or by clients in the portal, with signatures |
| `portal` | A page for an app's clients by magic link: their notes, emails, files and the app's sections |
| `reports` | Dashboards per org of the modules' metrics |
| `rules` | Automations: when an event happens and conditions match, run actions as the org's account |
| `tasks` | Projects with kanban boards, tasks with subtasks, checklists and comments, Excel/CSV import |
| `time` | Time logged per person and day on any record, timers, totals, CSV |

Also unused by the apps:

- `apps/auth-demo`: staff and client logins in one process with the portal between them. Not in AGENTS.md's layout.
- Module-host's cross-process support (see Improvements).

Used by one app only, for reference: `attune`, `capture`, `collections`, `prototypes` and `ai-kit` (Ebba); `telemetry`
(Lantern); `app-kit` and the other modules (HodnyPes); `push` (HodnyPes and Lantern).
