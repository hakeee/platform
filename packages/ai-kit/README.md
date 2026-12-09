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

## What's here (v0.1)

- `createOllamaClient({ baseUrl })` - `generate`, `embed`, and
  `generateStructured` (zod-schema-validated structured output, with one
  automatic retry on invalid JSON before throwing
  `InvalidStructuredOutputError`).

## What's next

See `ROADMAP.md` - Whisper transcription and browser voice capture are
designed there but not yet built (no local Whisper server exists yet to
build or test against).
