import { afterEach, describe, expect, it, vi } from "vitest";
import { createPauseDetector, createSpeechClient, float32ToPcm16, SpeechSessionError } from "./speech.ts";

/** A scripted stand-in for the llama.cpp realtime socket. */
class FakeSocket extends EventTarget {
  static last: FakeSocket;
  sent: Record<string, unknown>[] = [];
  closed = false;
  constructor(public url: string) {
    super();
    FakeSocket.last = this;
    queueMicrotask(() => {
      this.dispatchEvent(new Event("open"));
      this.emit({ type: "session.created", session: {} });
    });
  }
  send(data: string) {
    const event = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(event);
    if (event.type === "session.update") queueMicrotask(() => this.emit({ type: "session.updated", session: {} }));
  }
  close() {
    this.closed = true;
  }
  emit(event: Record<string, unknown>) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
  }
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
});

function useFakeSocket() {
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
}

describe("transcribe()", () => {
  it("uploads the clip as multipart with language and returns trimmed text", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ text: " hej då " }), { status: 200 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = createSpeechClient({ baseUrl: "http://127.0.0.1:9931/" });
    const text = await client.transcribe(new Uint8Array([1, 2, 3]), { language: "sv" });

    expect(text).toBe("hej då");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:9931/v1/audio/transcriptions");
    const form = init!.body as FormData;
    expect(form.get("language")).toBe("sv");
    expect((form.get("file") as File).name).toBe("audio.wav");
    expect((form.get("file") as File).size).toBe(3);
  });

  it("throws with the status on a failed request", async () => {
    globalThis.fetch = vi.fn(async () => new Response("no model", { status: 500 })) as unknown as typeof fetch;
    const client = createSpeechClient({ baseUrl: "http://127.0.0.1:9931" });
    await expect(client.transcribe(new Uint8Array([0]))).rejects.toThrow("500 no model");
  });
});

describe("openTranscription()", () => {
  it("live mode uses ?intent=transcription, streams deltas and resolves commit with the transcript", async () => {
    useFakeSocket();
    const deltas: string[] = [];
    const client = createSpeechClient({ baseUrl: "http://127.0.0.1:9931" });
    const session = await client.openTranscription({ mode: "live", onDelta: (d) => deltas.push(d) });
    const socket = FakeSocket.last;

    expect(socket.url).toBe("ws://127.0.0.1:9931/v1/realtime?intent=transcription");
    expect(socket.sent).toEqual([]); // no session.update needed

    session.append(new Int16Array(0));
    expect(socket.sent).toEqual([]); // empty chunks are dropped
    session.append(new Int16Array([1, -1]));
    expect(socket.sent[0]).toEqual({ type: "input_audio_buffer.append", audio: btoa("\x01\x00\xff\xff") });

    socket.emit({ type: "conversation.item.input_audio_transcription.delta", item_id: "a", delta: "And" });
    const committed = session.commit();
    socket.emit({ type: "input_audio_buffer.committed", item_id: "a" });
    socket.emit({ type: "conversation.item.input_audio_transcription.delta", item_id: "a", delta: " so." });
    socket.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "And so." });

    await expect(committed).resolves.toBe("And so.");
    expect(deltas).toEqual(["And", " so."]);
  });

  it("utterance mode sends language and prompt before resolving", async () => {
    useFakeSocket();
    const client = createSpeechClient({ baseUrl: "http://127.0.0.1:9931" });
    await client.openTranscription({ mode: "utterance", language: "sv", prompt: "Perform ASR.", sampleRate: 48000 });
    const socket = FakeSocket.last;

    expect(socket.url).toBe("ws://127.0.0.1:9931/v1/realtime");
    expect(socket.sent[0]).toEqual({
      type: "session.update",
      session: {
        type: "transcription",
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 48000 },
            transcription: { language: "sv", prompt: "Perform ASR." },
          },
        },
      },
    });
  });

  it("matches transcripts to commits by item id, even when completed arrives first", async () => {
    useFakeSocket();
    const client = createSpeechClient({ baseUrl: "http://x" });
    const session = await client.openTranscription({ mode: "utterance" });
    const socket = FakeSocket.last;

    const first = session.commit();
    const second = session.commit();
    socket.emit({ type: "input_audio_buffer.committed", item_id: "1" });
    socket.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "2", transcript: "two" });
    socket.emit({ type: "input_audio_buffer.committed", item_id: "2" });
    socket.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "1", transcript: "one" });

    await expect(first).resolves.toBe("one");
    await expect(second).resolves.toBe("two");
  });

  it("end() commits, waits for the text, then closes; later sends throw", async () => {
    useFakeSocket();
    const client = createSpeechClient({ baseUrl: "http://x" });
    const session = await client.openTranscription({ mode: "live" });
    const socket = FakeSocket.last;

    const ended = session.end();
    socket.emit({ type: "input_audio_buffer.committed", item_id: "a" });
    socket.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "a", transcript: "bye" });

    await expect(ended).resolves.toBe("bye");
    expect(socket.closed).toBe(true);
    expect(() => session.append(new Int16Array(1))).toThrow(SpeechSessionError);
  });

  it("close() rejects pending commits; server errors go to onError", async () => {
    useFakeSocket();
    const errors: Error[] = [];
    const client = createSpeechClient({ baseUrl: "http://x" });
    const session = await client.openTranscription({ mode: "live", onError: (e) => errors.push(e) });

    FakeSocket.last.emit({ type: "error", error: { message: "bad chunk" } });
    expect(errors.map((e) => e.message)).toEqual(["bad chunk"]);

    const pending = session.commit();
    session.close();
    await expect(pending).rejects.toThrow(SpeechSessionError);
  });
});

describe("audio helpers", () => {
  it("float32ToPcm16 scales and clamps", () => {
    expect(Array.from(float32ToPcm16(new Float32Array([0, 1, -1, 2, -2])))).toEqual([0, 32767, -32768, 32767, -32768]);
  });

  it("pause detector fires once after speech followed by enough silence", () => {
    const detector = createPauseDetector({ sampleRate: 1000, silenceMs: 300 });
    const loud = new Int16Array(100).fill(8000);
    const quiet = new Int16Array(100);

    expect(detector.push(quiet)).toBe(false); // silence before any speech never fires
    expect(detector.push(loud)).toBe(false);
    expect(detector.hasPendingSpeech).toBe(true);
    expect([detector.push(quiet), detector.push(quiet), detector.push(quiet)]).toEqual([false, false, true]);
    expect(detector.push(quiet)).toBe(false); // only once per pause
    expect(detector.hasPendingSpeech).toBe(false);
  });
});
