/**
 * Speech-to-text against a local llama.cpp server (`llama serve`) running
 * an audio model such as LiquidAI/LFM3-Audio-2B. Like the Ollama client,
 * nothing here touches disk: clips go into the request body from memory,
 * and live audio is streamed over a WebSocket.
 *
 * Two entry points:
 * - `transcribe(audio)`: one clip (WAV/MP3/FLAC bytes) in, text out, via
 *   the OpenAI-compatible `POST /v1/audio/transcriptions`.
 * - `openTranscription(options)`: a streaming session over
 *   `/v1/realtime` (OpenAI realtime schema). Send PCM16 mono chunks with
 *   `append`, and call `commit` at the end of an utterance to get its text.
 *
 * Kept free of TS-only syntax (enums, parameter properties) so `node` can
 * run it directly with type stripping.
 */

export interface SpeechClientConfig {
  /** e.g. `http://127.0.0.1:9931`. */
  baseUrl: string;
  /** Only needed when the server runs in router mode with several models. */
  model?: string;
}

export interface TranscribeOptions {
  /** ISO 639-1 code such as `"en"` or `"sv"`. Left out, the model detects it. */
  language?: string;
  /** Replaces the default instruction ("Transcribe audio to text"). */
  prompt?: string;
  /** File name sent with the upload. The server reads its extension to pick the decoder. */
  filename?: string;
}

interface SessionCallbacks {
  /** New text for an item, as the model produces it. */
  onDelta?: (delta: string, itemId: string) => void;
  /** The full text of an item, once it is complete. */
  onTranscript?: (transcript: string, itemId: string) => void;
  /** An `error` event from the server, or a socket failure. */
  onError?: (error: Error) => void;
}

export type TranscriptionSessionOptions = SessionCallbacks & {
  /** Sample rate of the PCM you will `append`. The server resamples it. Defaults to the model rate (16000 for LFM3-Audio). */
  sampleRate?: number;
} & (
    | {
        /**
         * Text streams in while the audio arrives, about once a second, and
         * the rest lands roughly 0.15 s after `commit`. This mode ignores
         * language and prompt settings, and in testing non-English speech
         * drifted into English, so prefer `"utterance"` for other languages.
         */
        mode: "live";
      }
    | {
        /**
         * The audio is prefilled as it arrives, and each committed utterance
         * is then transcribed on its own (about 1 s after `commit` on CPU).
         * Honours `language` and `prompt`.
         */
        mode: "utterance";
        language?: string;
        prompt?: string;
      }
  );

export interface TranscriptionSession {
  /** Sends a chunk of PCM16 mono samples (little-endian if passed as bytes). */
  append(pcm: Int16Array | Uint8Array): void;
  /** Ends the current utterance. Resolves with its full transcript. */
  commit(): Promise<string>;
  /** Commits whatever audio is still buffered, waits for its text, then closes the socket. Resolves with that text. */
  end(): Promise<string>;
  /** Closes the socket immediately. Any pending `commit` rejects. */
  close(): void;
}

export class SpeechSessionError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SpeechSessionError";
  }
}

type ServerEvent = {
  type: string;
  item_id?: string;
  delta?: string;
  transcript?: string;
  error?: { message?: string };
};

type Pending = { resolve: (text: string) => void; reject: (error: Error) => void };

export function createSpeechClient(config: SpeechClientConfig) {
  const httpBase = config.baseUrl.replace(/\/+$/, "");

  async function transcribe(audio: Blob | ArrayBuffer | Uint8Array, options: TranscribeOptions = {}): Promise<string> {
    const blob = audio instanceof Blob ? audio : new Blob([audio as BlobPart]);
    const form = new FormData();
    form.append("file", blob, options.filename ?? "audio.wav");
    if (config.model) form.append("model", config.model);
    if (options.language) form.append("language", options.language);
    if (options.prompt) form.append("prompt", options.prompt);

    const response = await fetch(`${httpBase}/v1/audio/transcriptions`, { method: "POST", body: form });
    if (!response.ok) {
      throw new Error(`Transcription request failed: ${response.status} ${await response.text().catch(() => "")}`.trim());
    }
    const data = (await response.json()) as { text: string };
    return data.text.trim();
  }

  function openTranscription(options: TranscriptionSessionOptions): Promise<TranscriptionSession> {
    const params = new URLSearchParams();
    if (options.mode === "live") params.set("intent", "transcription");
    if (config.model) params.set("model", config.model);
    const query = params.size > 0 ? `?${params}` : "";
    const ws = new WebSocket(`${httpBase.replace(/^http/, "ws")}/v1/realtime${query}`);

    // Commits waiting for the server to name their item, then items waiting for their transcript.
    const awaitingItem: Pending[] = [];
    const awaitingText = new Map<string, Pending>();
    const finishedEarly = new Map<string, string>();
    let closed = false;

    function failAll(error: Error) {
      for (const pending of [...awaitingItem.splice(0), ...awaitingText.values()]) pending.reject(error);
      awaitingText.clear();
    }

    function send(event: Record<string, unknown>) {
      if (closed) throw new SpeechSessionError("Transcription session is closed");
      ws.send(JSON.stringify(event));
    }

    const session: TranscriptionSession = {
      append(pcm) {
        if (pcm.length === 0) return; // an empty append is a wasted round trip; a flood of them swamps the socket
        send({ type: "input_audio_buffer.append", audio: pcm16ToBase64(pcm) });
      },
      commit() {
        return new Promise<string>((resolve, reject) => {
          awaitingItem.push({ resolve, reject });
          try {
            send({ type: "input_audio_buffer.commit" });
          } catch (error) {
            awaitingItem.pop();
            reject(error);
          }
        });
      },
      async end() {
        try {
          return await session.commit();
        } finally {
          session.close();
        }
      },
      close() {
        if (closed) return;
        closed = true;
        ws.close();
        failAll(new SpeechSessionError("Transcription session closed before the transcript arrived"));
      },
    };

    return new Promise<TranscriptionSession>((resolve, reject) => {
      let ready = false;
      const needsUpdate = options.mode === "utterance" || options.sampleRate !== undefined;

      ws.addEventListener("open", () => {
        if (!needsUpdate) return;
        const input: Record<string, unknown> = {};
        if (options.sampleRate !== undefined) input.format = { type: "audio/pcm", rate: options.sampleRate };
        if (options.mode === "utterance") {
          input.transcription = {
            ...(options.language ? { language: options.language } : {}),
            ...(options.prompt ? { prompt: options.prompt } : {}),
          };
        }
        ws.send(JSON.stringify({ type: "session.update", session: { type: "transcription", audio: { input } } }));
      });

      ws.addEventListener("message", (message: MessageEvent) => {
        let event: ServerEvent;
        try {
          event = JSON.parse(String(message.data)) as ServerEvent;
        } catch {
          return;
        }

        switch (event.type) {
          case "session.created":
          case "session.updated":
            if (!ready && (event.type === "session.updated" || !needsUpdate)) {
              ready = true;
              resolve(session);
            }
            break;
          case "input_audio_buffer.committed": {
            const pending = awaitingItem.shift();
            if (!pending || !event.item_id) break;
            const early = finishedEarly.get(event.item_id);
            if (early !== undefined) {
              finishedEarly.delete(event.item_id);
              pending.resolve(early);
            } else {
              awaitingText.set(event.item_id, pending);
            }
            break;
          }
          case "conversation.item.input_audio_transcription.delta":
            if (event.delta) options.onDelta?.(event.delta, event.item_id ?? "");
            break;
          case "conversation.item.input_audio_transcription.completed": {
            const itemId = event.item_id ?? "";
            const text = (event.transcript ?? "").trim();
            options.onTranscript?.(text, itemId);
            const pending = awaitingText.get(itemId);
            if (pending) {
              awaitingText.delete(itemId);
              pending.resolve(text);
            } else {
              finishedEarly.set(itemId, text);
            }
            break;
          }
          case "error": {
            const error = new SpeechSessionError(event.error?.message ?? "Unknown realtime server error");
            if (!ready) {
              reject(error);
              session.close();
            } else {
              options.onError?.(error);
            }
            break;
          }
        }
      });

      ws.addEventListener("error", () => {
        const error = new SpeechSessionError(`WebSocket error talking to ${httpBase}/v1/realtime`);
        if (!ready) reject(error);
        else options.onError?.(error);
      });

      ws.addEventListener("close", () => {
        closed = true;
        failAll(new SpeechSessionError("Transcription session closed by the server"));
        if (!ready) reject(new SpeechSessionError("WebSocket closed before the session started"));
      });
    });
  }

  return { transcribe, openTranscription };
}

export type SpeechClient = ReturnType<typeof createSpeechClient>;

/** Converts Web Audio float samples (-1..1) to PCM16, e.g. for an AudioWorklet's output. */
export function float32ToPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export interface PauseDetectorOptions {
  sampleRate: number;
  /** How long the signal must stay quiet after speech to count as a pause. Default 700 ms. */
  silenceMs?: number;
  /** RMS level (0..1) below which a frame counts as silence. Default 0.01. */
  threshold?: number;
}

/**
 * A minimal energy-based pause detector to decide when to `commit`.
 * `push` returns true once per pause that follows speech. It is a plain
 * loudness check, not a real VAD: in a noisy room raise `threshold`, or
 * swap in a proper VAD such as Silero.
 */
export function createPauseDetector(options: PauseDetectorOptions) {
  const threshold = options.threshold ?? 0.01;
  const silenceSamples = Math.round(((options.silenceMs ?? 700) / 1000) * options.sampleRate);
  let heardSpeech = false;
  let quietSamples = 0;

  return {
    /** True while speech has been heard since the last pause, i.e. there is audio worth committing. */
    get hasPendingSpeech() {
      return heardSpeech;
    },
    push(pcm: Int16Array): boolean {
      let sum = 0;
      for (let i = 0; i < pcm.length; i++) sum += (pcm[i]! / 0x8000) ** 2;
      const rms = pcm.length > 0 ? Math.sqrt(sum / pcm.length) : 0;

      if (rms >= threshold) {
        heardSpeech = true;
        quietSamples = 0;
        return false;
      }
      quietSamples += pcm.length;
      if (heardSpeech && quietSamples >= silenceSamples) {
        heardSpeech = false;
        return true;
      }
      return false;
    },
    reset() {
      heardSpeech = false;
      quietSamples = 0;
    },
  };
}

/** Base64 of PCM16 samples (little-endian), as the realtime API's `audio` fields expect. */
export function pcm16ToBase64(pcm: Int16Array | Uint8Array): string {
  const bytes = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}
