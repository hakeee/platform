# ai-kit

A small, framework-agnostic client for local-first AI calling, with one
rule: nothing it does ever touches disk. Every call is an in-memory
request/response round trip against a local model runner - enforced by
`src/diskGuard.test.ts`, which fails the suite if any file under `src/`
imports `node:fs`.

Extracted from [Ebba](https://github.com/), a personal journaling app
whose whole premise is an encrypted-at-rest vault - a library it depends
on quietly writing a plaintext temp file somewhere would undermine that,
so the constraint is load-bearing, not decorative.

## What's here

- `createOllamaClient({ baseUrl })` - `generate`, `embed`, and
  `generateStructured` (zod-schema-validated structured output, with one
  automatic retry on invalid JSON before throwing
  `InvalidStructuredOutputError`).
- `createSpeechClient({ baseUrl, model? })` - speech-to-text against a
  local `llama serve` (LFM3-Omni-2B or LFM3-Audio-2B):
  - `transcribe(audio, { language? })` - one WAV/MP3/FLAC clip from
    memory to text.
  - `openTranscription({ mode, ... })` - a streaming session: `append`
    PCM16 chunks, `commit` at each pause to get that utterance's text.
    `mode: "live"` streams words while you speak (best for English; it
    ignores `language`). `mode: "utterance"` honours `language`/`prompt`
    and returns each utterance about 1 s after `commit`.
  - Helpers: `float32ToPcm16` (Web Audio samples), `pcm16ToBase64`, and
    `createPauseDetector` (a simple loudness check that tells you when
    to `commit`).
- `createVoiceAgent({ baseUrl, model, instructions, tools, confirm, onEvent })` -
  a voice-and-text agent over `/v1/realtime`. Typed turns
  (`sendText`) and spoken turns (`appendAudio` + `endVoiceTurn`) share
  one conversation. The agent runs the tool loop itself: it validates
  arguments with zod (a bad call goes back to the model as an error),
  asks `confirm` before tools marked `confirm: true`, runs them, sends
  the results back, and stops after `maxSteps`. `onEvent` streams text
  deltas, tool calls, confirmations, tool progress and turn results for
  a UI. `cancel()` stops a turn.
- `createChatAgent({ chat, instructions, tools, confirm, onEvent })` -
  the same tool loop and events over any OpenAI-compatible chat server
  (llama.cpp, Ollama, colibri, a hosted API), for when the brain should
  be a bigger model than Omni. It keeps the conversation itself, can
  change instructions and tools mid-conversation, streams reasoning
  (`reasoning.delta`), and takes per-turn request fields
  (`sendText(text, { extra: { reasoning_effort: "medium" } })`). Text
  only: transcribe voice with Omni and send the transcript.
- `defineTool({ name, description, parameters: z.object(...), confirm?, run })` -
  one tool definition for both the agent and the chat client.
  `executeToolCall` validates, confirms and runs one call without
  throwing.
- `createChatClient({ baseUrl, model })` - `/v1/chat/completions` with
  images (`userMessage(text, [dataUrl])`), tools, and streaming that
  keeps a thinking model's reasoning separate from its answer.
- `createDecisionClient({ baseUrl, model })` - LiquidAI d1 via
  `/v1/systemone`: `decide(state, questions)`, `choose(state,
  instructions, criteria)` and `probability(state, instructions)`, all
  returning probabilities rather than text.
- Specialists (`specialists.ts`): `lookAtImageTool` (LFM3-VL-2B) and
  `thinkThroughTool` (LFM3-1.7B) as agent tools, `routeRequest` (d1:
  fast, think or vision) and `judgeConfirmation` (d1 reads "ja kör" or
  "nej, klockan sju istället" as approve, decline or change).

- Available-model settings (`models.ts`): `fetchAvailableModels(baseUrl)`
  lists what a server (the Repo Atlas AI router at
  `https://ai.dev.hakeee.cc`, or any OpenAI-compatible server) can serve
  right now — provider-prefixed ids, modalities (chat/vision/audio/
  embeddings) and started state. `createModelSettings({ app })` persists
  one explicit model choice per task (`chat`, `vision`, `audio`,
  `transcribe`, `embed`) namespaced by app (localStorage in the browser,
  memory elsewhere); `resolveModel({ task, available, settings })`
  picks the model to call: the app's choice if still available and
  capable, else preference patterns (`DEFAULT_MODEL_PREFERENCES`, the
  router's defaults), else the first started model that fits. Apps
  render their own selector UI from these; the Repo Atlas Local AI tab
  demos the pattern. The router matches this by task at request time
  (explicit model → optional classifier → per-task preferences →
  failover), so an app that passes its resolved id gets the same pick.

## Quick start

This package's `shell.nix` pins a llama.cpp new enough for these models
(the system channel's is too old), plus `pw-record` for the mic. From
`packages/ai-kit` in the platform repo:

```sh
nix-shell
pnpm llama          # router server on :9931 with every model in models.ini
                    # (first use of each model downloads it; ~7 GB in total)
# in another nix-shell:
node examples/agent.ts "Hur blir vädret i Göteborg i morgon?" "Sätt en påminnelse halv åtta om paraply"
pw-record --raw --rate 16000 --channels 1 --format s16 - | node examples/transcribe.ts - --model omni --language sv
# with a bigger model as the brain (Omni only transcribes):
node examples/agent.ts --brain http://127.0.0.1:8000 --wav request.wav "Jag ska vara i Lund 09:10, tåget tar 50 min. När ska jag gå?"
```

`models.ini` runs llama.cpp in router mode: one server, one port, and
each request names its model (`omni`, `vision`, `thinker`, `decider`,
`audio`). Models load on first use, and the least recently used one is
unloaded beyond four.

```ts
const agent = await createVoiceAgent({
  baseUrl: "http://127.0.0.1:9931",
  model: "omni",
  instructions: "Svara kort på svenska.",
  tools: [
    defineTool({
      name: "set_reminder",
      description: "Create a reminder at a time of day (HH:MM)",
      parameters: z.object({ time: z.string().regex(/^\d\d:\d\d$/), text: z.string() }),
      confirm: true,
      run: (reminder) => reminders.add(reminder),
    }),
  ],
  confirm: async ({ call, args }) => askTheUser(call.name, args),
  onEvent: (event) => render(event),
});
await agent.sendText("Påminn mig halv åtta om att ringa mamma");
agent.appendAudio(pcm16Chunk); // repeatedly, while the user talks
await agent.endVoiceTurn();
```

## Which model does what

Measured on CPU (28 threads, Q4/Q8 GGUFs, llama.cpp 1.1.0):

| Model | Role | Notes |
| --- | --- | --- |
| LFM3-Omni-2B | front end: voice and text in, tool calls | about 1 s per reply; matched or beat LFM3-Audio at transcription and spoken tool requests |
| LFM3-VL-2B | images | thinks first, 8-12 s; got a receipt total and a shape count right where Omni didn't |
| LFM3-1.7B | reasoning | thinks first, 3-35 s; got time arithmetic right where Omni didn't |
| d1-2B | decisions | 2.5-5 s; routed 13/13 demo requests correctly; read confirmations as approve/decline/change |
| LFM3-Audio-2B | speech only | kept for comparison; Omni replaces it |
| Qwen3.6-35B-A3B (colibri, not in models.ini) | the brain: reasoning and tools | 6-9 s for a tool turn, 10-70 s when it thinks; parallel tool calls, read misheard transcripts correctly, got every demo task right |

The small models are good at their one job, and Omni's ears are the
best part: Swedish transcription in under a second. As the brain, Omni
falls short: it gets time maths wrong, won't delegate, and slips on
Swedish times. With a bigger chat model available, the best split is
that **Omni listens, the big model thinks**: transcribe each utterance
with Omni, send the text to `createChatAgent`, and let d1 decide per
turn whether the model should think first (`reasoning_effort`), since
thinking costs 10 s or more. The vision model stays a tool
(`look_at_image`); the big model calls it by itself.

What testing showed about the small models together:
- Omni won't delegate on its own: told to use `think_through`, it still
  answered time maths itself (wrongly). `tool_choice: "required"` is
  accepted but not reliably enforced over realtime, and the server
  rejects client-made function calls. What works: route with d1 first,
  run the specialist yourself, and pass its answer to the turn as a
  `note`. `examples/agent.ts` and the demo do this.
- Spoken output is unusable on both Omni and Audio: with audio output
  on, Omni stops calling tools, and read-back tests produced the wrong
  words, sometimes in another language. The agent replies in text; the
  demo speaks it with the browser's own voice.
- Small-model slips: "halv åtta" became 08:30 until the instructions
  spelled it out, and an optional `day` argument was often left out (so
  make it required). A declined change works best returned as the
  user's own message (`userMessage`), not inside the tool error.
- A realtime session holds a server slot until it closes, and the
  server keeps generating after a socket closes. So give the front-end
  model enough slots (`np`), and cap responses: the agent sets
  `max_output_tokens` and cancels on `close()`.
- Instructions and tools can't change once a conversation has started;
  the input sample rate can.

And with Qwen3.6 as the brain:
- Without thinking it got the meeting arithmetic wrong (15:05);
  `reasoning_effort: "medium"` fixed it (15:55, 11 s).
  `chat_template_kwargs.enable_thinking` did nothing on colibri.
- It took a misheard "Jötuborg" literally until told that messages are
  transcribed speech, and once claimed to set a reminder without
  calling the tool. The demo's instructions now cover both.
- Checks belong in the tool schema: a zod `refine` that rejects a
  reminder time that has already passed goes back to the model before
  the user is asked to confirm, and it fixes the call itself.

Speech details: an 11 s English clip took 0.6 s to transcribe. In live
mode the final words arrived 0.15 s after `commit`; in utterance mode,
about 1 s after. Don't commit a buffer that holds only silence: the
model invents a word. Check `createPauseDetector().hasPendingSpeech`
first.

A browser demo of all of it is `apps/ai-kit-demo` (`pnpm ai-demo` under devhost, with this package's `pnpm llama`
router running; its README says how).

## Speech to text for apps: the Whisper server

`whisper/server.py` (`pnpm whisper`, its own `whisper/shell.nix`) serves faster-whisper (Whisper
large-v3-turbo) on `http://127.0.0.1:9932` with the OpenAI `POST /v1/audio/transcriptions`, which libs/ai's
`openAiCompatibleTranscriber` and the ai module's dictation (`DictateButton`) speak. Uploads are decoded from
memory, nothing is kept or logged, one clip at a time, silence cut first (Whisper invents sentences for quiet
clips otherwise), localhost only. `WHISPER_THREADS`, `WHISPER_BEAM` (1), `WHISPER_MODEL`, `WHISPER_DEVICE`.

Measured 2026-12-12 on the host (28 cores, load ~30 from other work, colibri on the GPU), a short spoken sentence:

| | Czech | English | time |
| --- | --- | --- | --- |
| LFM3-Omni (`llama serve`) | unusable (garbled words) | right | fast |
| Whisper large-v3-turbo, faster-whisper, CPU, int8 | nearly perfect | right | 13–18 s |
| the same, whisper.cpp q5, CPU, `-ac 512` (a shorter window: cuts off long turns) | good | | ~6 s |

Whisper pads every clip to 30 s, so a sentence costs the same as half a minute: on a busy CPU, ~13 s each.
Omni can't do Czech. Faster options: Whisper on the GPU (whisper.cpp with CUDA, about 1 GB of VRAM; it's
compiled once by nix), or a shorter window (`-ac`), which cuts off longer turns.

## What's next

See `ROADMAP.md`.

## What agents need to know

local-first AI that never touches disk (a test guards it): Ollama client, speech-to-text and a voice agent against `llama serve` (LFM3 models, `models.ini`; its own `shell.nix` pins llama.cpp), a chat agent with zod tools for any OpenAI-compatible server, decisions (LiquidAI d1). libs/ai is the drafting assistant modules use; the two overlap on Ollama and may merge

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)
