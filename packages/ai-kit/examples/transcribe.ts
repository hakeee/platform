// Live transcription demo for createSpeechClient. Run inside `nix-shell`,
// with the router server running (`pnpm llama`). `--model` picks the
// preset (omni or audio); a single-model server ignores it.
//
//   Microphone (PipeWire), Swedish:
//     pw-record --raw --rate 16000 --channels 1 --format s16 - | node examples/transcribe.ts - --mode utterance --language sv
//   Microphone, English, words as you speak:
//     pw-record --raw --rate 16000 --channels 1 --format s16 - | node examples/transcribe.ts - --mode live
//   A 16 kHz mono PCM16 WAV file, fed at real-time speed:
//     node examples/transcribe.ts speech.wav --mode live
//
// Unlike src/, examples may touch disk: this one reads the file you pass.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { createPauseDetector, createSpeechClient } from "../src/speech.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    mode: { type: "string", default: "utterance" },
    language: { type: "string" },
    url: { type: "string", default: process.env.LFM_AUDIO_URL ?? "http://127.0.0.1:9931" },
    rate: { type: "string", default: "16000" },
    model: { type: "string", default: "omni" },
  },
});
const source = positionals[0] ?? "-";
const sampleRate = Number(values.rate);
const mode = values.mode === "live" ? "live" : "utterance";

const client = createSpeechClient({ baseUrl: values.url, model: values.model });
const session = await client.openTranscription(
  mode === "live"
    ? { mode, sampleRate, onDelta: (delta) => process.stdout.write(delta), onTranscript: () => process.stdout.write("\n") }
    : { mode, sampleRate, language: values.language, onTranscript: (text) => text && console.log(text) },
);
const pauses = createPauseDetector({ sampleRate });
const commits: Promise<string>[] = [];

function feed(bytes: Uint8Array) {
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  session.append(pcm);
  if (pauses.push(pcm)) commits.push(session.commit());
}

if (source === "-") {
  let carry = new Uint8Array(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    const bytes = new Uint8Array(carry.length + chunk.length);
    bytes.set(carry);
    bytes.set(chunk, carry.length);
    const even = bytes.length - (bytes.length % 2);
    feed(bytes.slice(0, even)); // copy, so the Int16Array view is aligned
    carry = bytes.slice(even);
  }
} else {
  const wav = new Uint8Array(await readFile(source));
  const pcm = wavData(wav);
  const chunkBytes = (sampleRate / 10) * 2; // 100 ms
  for (let i = 0; i < pcm.length; i += chunkBytes) {
    feed(pcm.slice(i, i + chunkBytes));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

await Promise.allSettled(commits);
// Committing a buffer of pure silence makes the model invent a word, so only flush real speech.
if (pauses.hasPendingSpeech) await session.end();
else session.close();

/** The samples of a PCM WAV file (finds the `data` chunk rather than assuming a 44-byte header). */
function wavData(wav: Uint8Array): Uint8Array {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const id = String.fromCharCode(...wav.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    if (id === "data") return wav.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + (size % 2);
  }
  throw new Error("No data chunk in WAV file");
}
