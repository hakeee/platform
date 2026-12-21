# ai-kit demo

A test page for everything in `@hakeee/ai-kit` against local Liquid AI
models, in four tabs:

- **Assistant**: type, or hold the mic button (or the space bar) and
  talk. Pick the brain:
  - **Qwen3.6-35B-A3B** (default when `/brain` answers): Omni transcribes
    each utterance and the transcript goes to the big model, which
    calls the tools (weather, reminders, a shopping list; the panels on
    the right show their effects). d1-2B decides per turn whether it
    thinks first ("Thinking: d1 decides / always / never"); its
    reasoning streams into a collapsible block. For images it calls
    LFM3-VL-2B through `look_at_image` itself.
  - **LFM3-Omni-2B alone**: Omni hears the audio directly and runs the
    conversation. Before each turn d1 routes it: reasoning questions
    go to LFM3-1.7B and image questions to LFM3-VL-2B first, shown as
    tool cards with the specialist's thinking streaming in. Reminders need your OK:
  press Allow/Deny, or type or say "ja", "nej" or "nej, klockan sju
  istället" and d1 reads it as approve, decline or change. Toggles:
  voice transcript (a parallel Omni transcription session), specialist
  models, d1 routing, spoken replies (the browser's own voice), and
  sending voice on a pause instead of on release.
- **Speech to text**: live and per-utterance mic transcription, and
  file upload, with Omni or LFM3-Audio.
- **Compare models**: one question (optionally with an image) to Omni,
  VL-2B, LFM3-1.7B and the brain in turn, with times, token counts and
  reasoning.
  The presets are the bake-off cases where Omni gets it wrong.
- **Decisions**: d1 directly. Edit the state and the questions (JSON)
  and see the probabilities.

The strip at the top shows which models the router has loaded; click
one to load or unload it. The dashed chip is the brain, which the
router doesn't manage.

```sh
# from the platform root; terminal 1: the router with every model (packages/ai-kit's models.ini)
nix-shell shell.nix --run 'pnpm --filter @hakeee/ai-kit llama'
# terminal 2: the page, at https://ai-demo.dev.hakeee.cc
devhost -n ai-demo -- nix-shell shell.nix --run 'pnpm ai-demo'
```

The first use of each model downloads it (~7 GB in total). Omni and d1
load at startup; the others load on first use, which adds a few seconds
once.

The browser never talks to llama.cpp directly. Vite proxies `/llama`
(HTTP and the realtime WebSocket) to `LLAMA_URL`, which defaults to
`http://127.0.0.1:9931`, and `/brain` to `BRAIN_URL`, default
`http://127.0.0.1:8000` (colibri serving Qwen3.6). Any OpenAI-compatible
server with tool calling works there, e.g.
`BRAIN_URL=http://127.0.0.1:11434` for Ollama; the first model
it lists is used. No CORS setup either way. The mic needs a
secure context: devhost's HTTPS name gives it one.

How the mic path works: `getUserMedia` → AudioWorklet (`public/pcm-tap.js`,
100 ms batches) → `float32ToPcm16` → the realtime session (`src/mic.ts`).
The AudioContext runs at the device rate and the server resamples. In the
assistant the mic stays open after first use (so the next turn starts
instantly) until you press "Turn mic off"; on a Bluetooth headset an open
mic switches it to its lower-quality headset profile.

Sample images for the examples are in `public/samples/`.

Moved here from the frozen `../ai-kit/demo` (its commit d24df63) on 2026-12-21: `@hakeee/ai-kit` is the workspace
package (its source, under the development condition), and Vite takes devhost's `PORT`.

## Turning it into an app's page

It is laid out like an app's `web` package (Vite 8, React 19, Tailwind 4). In an app:
- Swap the plain Tailwind for `@hakeee/ui` components and the theme
  token utilities (`bg-card`, `text-muted-foreground`, …).
- Production has no Vite proxy. Either let the app's api proxy `/llama`
  (and authenticate it, since llama.cpp has no auth of its own), or have
  Caddy route it.
- The demo tools (`src/assistant/demoTools.ts`) are fakes; real ones
  would call the app's api.
