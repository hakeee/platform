# Prototypes: features the AI builds for one person (built)

The idea: a person's ideas (the capture inbox) and their habits (attune) together say what they're missing. The AI can
build a small feature for them, as a prototype, and they use it. If it keeps being useful, it can be offered to others
and, eventually, become a real module. They can bring their own AI tokens for it.

Built as the `prototypes` module (`modules/prototypes`), with session policies in module-host, attune suggestion
sources (`libs/module-kit/./suggestions`), and Ebba as the first app wired to it (its own ai module sketches, one
person, so a proven prototype is offered as "make it a lasting part of the app?" rather than shared). The demo app
shows it against a canned model when no real one is configured. The tier 1 table below is corrected to what a bundle
actually holds; the one piece not built is tier 2's server code in its own process ("if ever needed").

This builds on what exists: capture (ideas), attune (habits, suggestions with limits, undo), collections (data
defined as data), forms, rules, reports, the ai module (providers, consent, usage), vault-service (scopes, sealed boxes,
remote vaults) and module-host's IAM.

## The firm line

**Generated code never runs as a module in the app's process.** module-host is explicitly not a sandbox ("you trust
what you build and deploy"), and vault-service says the same: "a feature you don't trust has to run in its own
process". Its safety comes from boot-time checks (contracts, migrations, table ownership, IAM, the org guard).
Loading AI-written code at runtime would bypass all of them with the person's decrypted data in reach. So prototypes
come in tiers, and only the last one reaches trusted code, through review.

## Tier 1: compositions, no code

Most small features are things the platform already expresses as data. The AI writes a **bundle** of them, checked
against the contracts' JSON Schemas (`schemas/`), in the person's own space:

| Piece | Module | Example |
|---|---|---|
| A list with fields | collections | "Climbing log": date, route, grade, sent |
| A form | collections' QuickAdd, on the prototype's page | log a climb from the home page |
| The latest entries | collections, shown on the page | this month's climbs |
| A chart | collections' entries counted by day, week or month, on the page (reports' dashboards are the org's, so a personal chart lives here instead) | climbs per week |
| A pin | attune, with `when` (weekday and part of day) | the climbing log pinned on Tuesday evenings |
| A reminder | prototypes itself: due in the person's time zone, shown in the app (and sent through the app's `notify`, where it has one). Rules run as the org's account and can't touch vault data, so no piece is a rule | every Sunday evening, remind me to log the week |
| A prompt | prototypes asks the person's model (the app's or their own) when they press it; with a list named, its entries go along | "coach me on my climbing log" |
| A note | prototypes keeps the text (encrypted, for this prototype) | goals |

- The bundle is one unit: installed together, listed together on attune's learned page, undone together.
- It needs no strong model: structured output against the schemas, so the local model (Ollama) is enough.
- It's safe by construction: everything goes through the modules' own commands as the person, validated, IAM-checked
  and audited.
- Collections being personal and encrypted means a bundle's data is as private as the rest of the person's.

Build this tier first. If it covers most ideas, the other tiers may never be needed.

## Tier 2: sandboxed code, when composing isn't enough

- **Browser.** Generated UI runs in an `<iframe sandbox="allow-scripts">` (an opaque origin: no cookies, no storage of
  the app's) with CSP `default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'`. No network at all.
- **A capability bridge.** The frame talks to the page by `postMessage` only. The page checks each request against the
  prototype's **manifest** of capabilities ("read collection 7", "add tasks", "draft with the ai module"), which the
  person granted at install in plain words, and makes the call as the person through the normal contract RPC
  (validated, IAM-checked, audited as "Hakan via prototype Climbing coach").
- **Session policies in IAM** (module-host). A prototype acts as the person but can do no more than its grant: the
  effective permission is the person's AND the prototype's policy, the way AWS session policies work. Deny already beats
  allow, so the change is small: calls carry the prototype id, and the host checks both.
- **Never grantable:** anything that leaves the app (email, the client portal, push to others, files shared out),
  IAM, other people's data. Writes that are hard to undo ask each time.
- **Server code, if ever needed,** runs in its own process with `createRemoteVault` and a per-scope secret for *one*
  scope (`proto.<id>`): it can fetch that scope's keys and nothing else, never the DEK or other modules' data. It calls
  modules over module-host's internal channel, with the same session policy. This is the setup worker processes
  already use.
- Generated code is pinned by hash. It never updates silently: a new version is a new suggestion.

## Tier 3: from prototype to a real feature

1. **It proves itself.** It's still in use after 4 weeks and hasn't been undone (attune's metrics). attune suggests:
   "Share this with others?"
2. **What's shared is the description, never the data:** the manifest, the bundle or the code, and the idea text if
   the person chooses (their name too, only if they choose it). It goes to the app owner, who decides on the
   prototypes module's reviews page (not the approvals module, whose requests are about records).
3. **The owner decides:**
   - **Publish it as a template.** Others install it with their own grants, pinned by hash, from a shared library like
     snippets' shared one.
   - **Graduate it to a module.** A coding agent, working from AGENTS.md, turns the spec into `modules/<name>` with a
     contract, migrations, privacy hooks, `en`/`cs` strings and tests. A human reviews the PR, CI runs, and it's
     released like any module. **This is the only path by which code enters the trusted process.**

## The loop with attune and capture

- A new suggestion kind, `prototype`. Evidence comes from capture (several ideas on one theme) and attune (a habit
  that's awkward today, like notes written every Tuesday in the same shape). It follows the same limits as every other
  suggestion (one at a time, a few a week, "never" is final). Example: *"You've written down four ideas about climbing
  and log sessions as notes every Tuesday. Want me to sketch a climbing log?"*
- The person sees a preview before installing it: the bundle rendered, or the frame running on sample data.
- A prototype nobody opens for 30 days is suggested for removal (attune's unused detector), so prototypes don't rot
  into clutter.

## Bring your own tokens

- **Per-person AI providers in the prototypes module** (not the ai module: a person's key is for sketching for them,
  and the ai module's providers are the app's). The key is stored in *their* vault (sealed under `prototypes.key`), so
  it's usable only while they're unlocked. A stolen database or cookie can't spend their tokens. Jobs that need it
  wait for the unlock, as jobs already do. The person chooses whether it's used for code only (tier 2 generation
  needs a strong model) or for every sketch and question.
- **A monthly budget per person,** counted by the prototypes module per person (their own provider's tokens; the app
  model's are the app's to count). Tier 1 runs on the local model; tier 2 code generation realistically needs a
  strong hosted model, which is where the person's own key comes in.
- **What the model sees:** the idea text, the contracts' schemas, and usage counts. The person's records go along only
  when they attach them, under the ai module's existing consent rules.

## Risks

- **Prompt injection.** Captured text and records feed the generator; a hostile string (a client's note) could steer
  it. Mitigations: the sandbox, no network, grants shown in plain words and limited to what's listed, and human review
  before anything graduates.
- **Exfiltration through capabilities.** Nothing outward-facing can be granted; reads are scoped to named collections.
- **Cost.** Budgets per person, usage visible to them.
- **Engagement creep.** Prototypes are judged like every suggestion: kept and used, not time spent. Unused ones are
  offered for removal.

## Build order (done, 2026-12-13, except where noted)

1. A bundle format (JSON Schema: `bundleDto`, `schemas/prototypes.json`) and an installer that applies it through the
   modules' commands as the person, with undo as one unit. Done.
2. Suggestions in attune (a suggestion source, `libs/module-kit/./suggestions`, rather than a new change kind in
   attune itself), with generation by the local model, a daily scan of ideas, and a preview on sample data. Done.
3. Per-person AI providers and budgets: in the prototypes module rather than the ai module - the person's own
   OpenAI-compatible provider, its key sealed in their vault (`prototypes.key`), used for code only or for
   everything, with a monthly token budget counted per person. Done.
4. IAM session policies in module-host (a caller's `session`, checked on every call and reported as `via` for
   audits); the sandboxed frame and its capability bridge, with grants shown at install and hard-to-undo writes
   confirmed each time. Done. Server code in its own process: not built, and only if ever needed.
5. Sharing as templates (the app owner decides publish / graduate / decline; graduation is a brief for a coding
   agent, generated from the shared description) rather than through the approvals module. Done. Ebba, being one
   person's app, uses the "make it a lasting part of the app?" variant of the share suggestion.

## Open questions

- Do tier 1 bundles cover enough to make tier 2 unnecessary? Measure it before building tier 2.
- Should shared templates carry their author's name? (Their consent, and whether it's a feature or a burden for them.)
- Shared collections (org data) would let bundles serve teams, and the assistant and rules read them, but they lose
  the personal encryption. Personal and shared probably need to be separate kinds.
