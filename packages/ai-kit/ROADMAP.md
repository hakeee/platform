# ai-kit roadmap

## v0.1 - Ollama client (done)

Extracted from `apps/worker/src/ollama.ts` in Ebba, with one real change:
the original read `process.env.OLLAMA_BASE_URL` inside every function,
which is fine for an app but wrong for a library. `createOllamaClient({
baseUrl })` takes it explicitly instead - the caller reads its own env
var and passes the value in.

- `generate` / `embed` - thin fetch wrappers around `/api/generate` and
  `/api/embeddings`.
- `generateStructured` - converts a zod schema to JSON Schema, passes it
  as Ollama's `format`, validates the response, retries once on invalid
  JSON, then throws `InvalidStructuredOutputError`.
- `diskGuard.test.ts` - a standing test that fails if anything under
  `src/` ever imports `node:fs`. Turns "nothing touches disk" from an
  accident of what nobody happened to write into something the suite
  actually enforces.

## v0.2 - speech-to-text client (done)

The original plan was a Whisper client. A local LFM3-Audio-2B behind
llama.cpp's `llama serve` turned out to cover the same ground and more.
It gives one-shot transcription (`/v1/audio/transcriptions`) and true
streaming (`/v1/realtime`, the OpenAI realtime schema), it runs on CPU
faster than real time, and the same model can later do TTS and voice
chat with tool calls. So `createSpeechClient` targets that server instead:

- `transcribe(audio)` - multipart upload straight from memory, as
  designed for Whisper.
- `openTranscription({ mode })` - a WebSocket session with
  `append`/`commit`/`end`. It matches commits to transcripts by item id,
  so overlapping commits resolve correctly.
- Server: `llama serve -hf LiquidAI/LFM3-Audio-2B-GGUF:Q4_K_M`, with
  llama.cpp pinned from nixos-unstable in `shell.nix` (needs b11960+).

Findings from testing (llama.cpp 1.1.0, CPU):
- `mode: "live"` (`?intent=transcription`) streams words about every
  second, but it ignores `language`. Swedish speech came back partly
  translated into English. `mode: "utterance"` honours `language` and
  transcribed Swedish correctly, about 1 s after commit.
- Committing pure silence makes the model invent a word, so callers
  should only commit after speech.
- Tested with recorded and synthesized clips at real-time speed, and
  since then with a real microphone (a Bluetooth headset) from the
  terminal and the browser demo.

## v0.3 - agent harness and specialist models (done)

LFM3-Omni-2B replaced LFM3-Audio as the front end: it transcribed as
well, handled spoken tool requests better, and also takes images. A
bake-off then showed the specialists win where the task needs thinking
(VL-2B on receipt totals and counting, LFM3-1.7B on time arithmetic),
at 4-40x the time on CPU. So the kit uses each model for its job:

- `createVoiceAgent` - realtime agent with a tool loop, zod validation,
  confirmations, cancel, step and token caps.
- `createChatClient` - chat completions with images, tools, streamed
  reasoning.
- `createDecisionClient` - d1 (`/v1/systemone`), plus `routeRequest`
  and `judgeConfirmation` on top of it.
- `models.ini` - one llama.cpp router server for all five models
  (`pnpm llama`).
- `demo/` - assistant, speech, model comparison and decisions tabs.

The README's "Which model does what" lists what testing found,
including what didn't work (spoken output, forcing tool calls).

## v0.3.1 - a bigger brain (done)

Testing the demo made it clear that only Omni's ears were good
enough; reasoning and tool choice need a bigger model. So:

- `createChatAgent` - the same tool loop and `AgentEvent`s over chat
  completions, so a UI can swap brains. Streams reasoning, keeps the
  conversation client-side, takes per-turn `extra` request fields.
- `runAgentToolCall` - the tool step shared by both agents.
- Demo: a brain picker (Qwen3.6-35B-A3B via colibri on :8000, proxied as
  `/brain`, or Omni alone), with d1 deciding when the brain thinks.
- `examples/agent.ts --brain <url>`.

## v0.4 - browser voice capture (partly done)

The demo has the mic path (AudioWorklet → PCM16 → realtime session) in
`demo/src/mic.ts`; it could move into the kit as below once a second app
needs it. The original design, still unbuilt:

- `browser/voiceCapture.ts` - a `MediaRecorder` wrapper that produces an
  in-memory `Blob`, uploaded directly when recording stops. Deliberately
  not persisted to IndexedDB (unlike a text-entry offline queue might be)
  - a dropped network call just means "try recording again," not "lose
  this one specific take," so there's nothing worth queuing to disk for.
- Published as a subpath export (`@hakeee/ai-kit/browser`) once it
  exists, so a Node-only consumer of the Ollama/Whisper clients never
  pulls in browser-only code.

## v0.5 - pluggable backend interface (stretch, started)

Partly there: `createChatAgent` takes any `ChatClient`, and every
OpenAI-compatible server (llama.cpp, colibri, Ollama's `/v1`) works
behind it. Still open: a `{ generate, embed, transcribe }` interface both clients implement,
so a consumer could swap in a different backend later. Not worth
designing until there's an actual second backend to design it against -
right now it would just be `createOllamaClient`'s own shape renamed.

## Open questions

- LFM3-Audio vs Whisper on real recordings (Swedish especially): the
  tests so far used one real English clip and synthesized Swedish. A
  bake-off with real dictation would settle whether `utterance` mode is
  accurate enough or a Whisper backend is still worth adding (that would
  be the second backend v0.5 is waiting for).
- `createPauseDetector` is a loudness threshold, not a VAD. It may need
  Silero VAD or similar in a noisy room.
- d1 takes 2.5-5 s per decision on CPU, which every routed turn pays.
  Worth trying a smaller quant than Q8_0, smaller batch settings, or a
  GPU before routing every turn in a real app.
- Native speech output: retest when llama.cpp or the models update;
  today the demo uses the browser's speechSynthesis.
- Whether voice capture's dropped-take failure mode (see v0.4) is
  actually acceptable once this is used somewhere the recording itself
  is expensive to redo (a long dictation, not a quick journal note) -
  Ebba's own use case is the latter, so this hasn't been tested against
  the former yet.
