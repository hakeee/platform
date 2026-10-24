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

## v0.2 - Whisper transcription client (designed, not built)

Nothing in Ebba touches audio today, and there's no local Whisper server
running to build or test this against yet - writing the client blind
would be guesswork, not code. The design, so it's ready the moment a
server exists:

- Stand up a local Whisper server as a host service, the same way Ollama
  runs outside docker-compose for Ebba (GPU access is simpler that way).
  Default target: `whisper.cpp`'s `server` binary - its `/inference`
  endpoint takes a multipart file upload, no Python runtime needed.
  `faster-whisper`'s own HTTP server is the alternative worth a bake-off
  against, same spirit as Ebba's own Ollama model bake-off.
- `createWhisperClient({ baseUrl }) => { transcribe(audio: Buffer):
  Promise<string> }` - the audio buffer goes into the multipart request
  body directly, in memory, never through a temp file. Mirrors
  `createOllamaClient`'s shape (a config factory returning bound
  methods) so the two clients feel like the same library.
- Covered by `diskGuard.test.ts` the same as everything else here.

## v0.3 - browser voice capture (designed, not built)

- `browser/voiceCapture.ts` - a `MediaRecorder` wrapper that produces an
  in-memory `Blob`, uploaded directly when recording stops. Deliberately
  not persisted to IndexedDB (unlike a text-entry offline queue might be)
  - a dropped network call just means "try recording again," not "lose
  this one specific take," so there's nothing worth queuing to disk for.
- Published as a subpath export (`@hakeee/ai-kit/browser`) once it
  exists, so a Node-only consumer of the Ollama/Whisper clients never
  pulls in browser-only code.

## v0.4 - pluggable backend interface (stretch, not started)

A `{ generate, embed, transcribe }` interface both clients implement,
so a consumer could swap in a different backend later. Not worth
designing until there's an actual second backend to design it against -
right now it would just be `createOllamaClient`'s own shape renamed.

## Open questions

- `whisper.cpp` vs `faster-whisper`: same kind of bake-off Ebba ran for
  `llama3.1:8b-instruct` vs `qwen2.5:7b-instruct` - needs real audio
  samples and the actual deployment box's CPU/GPU budget, not a guess.
- Whether voice capture's dropped-take failure mode (see v0.3) is
  actually acceptable once this is used somewhere the recording itself
  is expensive to redo (a long dictation, not a quick journal note) -
  Ebba's own use case is the latter, so this hasn't been tested against
  the former yet.
