import { describe, expect, it } from "vitest";
import {
  AiTimeoutError,
  AiUnavailableError,
  buildChatMessages,
  buildMessages,
  createAssistant,
  fakeEmbedder,
  fakeProvider,
  openAiCompatibleTranscriber,
  wavOf,
  limitProvider,
  ollamaEmbedder,
  ollamaProvider,
  openAiCompatibleEmbedder,
  openAiCompatibleProvider,
  redactContacts,
  type UsageEvent,
} from "./index.js";

const note = { id: "lesson-note", system: { en: "You write lesson notes.", cs: "Píšeš poznámky z lekcí." }, facts: ["lesson", "dog"], maxChars: 40 } as const;

describe("prompts", () => {
  it("keeps only allowed facts, redacts contacts and names the language", () => {
    const [system, user] = buildMessages(note, {
      language: "cs",
      facts: { lesson: "Agility 60 min", dog: "Rex", email: "jana@example.com", empty: "" },
      material: ["Call +420 777 123 456 or jana@example.com", "pays from CZ65 0800 0000 1920 0014 5399"],
    });
    expect(system!.content).toBe("Píšeš poznámky z lekcí.");
    expect(user!.content).toContain("- lesson: Agility 60 min");
    expect(user!.content).not.toContain("jana@example.com");
    expect(user!.content).toContain("Call [phone] or [email]");
    expect(user!.content).toContain("pays from [account]");
    expect(user!.content.endsWith("Write in Czech.")).toBe(true);
    expect(redactContacts("2026-11-30 at 18:00")).toBe("2026-11-30 at 18:00");
    // A date and a time, or dates in a row, aren't a phone number.
    expect(redactContacts("2026-09-29 18:00 Meadow, 2026-12-01 2026-12-08")).toBe("2026-09-29 18:00 Meadow, 2026-12-01 2026-12-08");
    expect(redactContacts("1. 12. 2026 18:00")).toBe("1. 12. 2026 18:00");
    expect(redactContacts("call 777 123 456 or +420 602 333 444")).toBe("call [phone] or [phone]");
  });

  it("numbers the knowledge base's passages so answers can cite them", () => {
    const [, user] = buildMessages(note, {
      language: "en",
      knowledge: [
        { title: "Recall", heading: "On a long line", text: "Reward every return. Call 777 123 456." },
        { title: "Price list", text: "A lesson is 450 CZK." },
      ],
    });
    expect(user!.content).toContain("[1] Recall — On a long line\nReward every return. Call [phone].");
    expect(user!.content).toContain("[2] Price list\nA lesson is 450 CZK.");
  });

  it("gives a draft the records it's about, redacted, before the request", () => {
    const [, user] = buildMessages(note, {
      language: "en",
      context: [{ title: "Client Anna", facts: { dog: "Rex", phone: "777 123 456" }, text: "Goal: recall in the park." }],
      instruction: "Write it",
    });
    expect(user!.content).toContain("What this is about (from the app's records):\n\n## Client Anna\n- dog: Rex\n- phone: [phone]\nGoal: recall in the park.");
    expect(user!.content.indexOf("Client Anna")).toBeLessThan(user!.content.indexOf("Request: Write it"));
  });
});

describe("chat", () => {
  it("puts context and knowledge behind the instructions, then the conversation, redacting contacts", async () => {
    const messages = buildChatMessages(note, {
      language: "en",
      context: [{ title: "Client Anna Malá", facts: { dog: "Rex", phone: "777 123 456", none: null }, text: "Last lesson: recall, 8 of 10." }],
      knowledge: [{ title: "Recall", heading: "Steps", text: "Reward every return." }],
      messages: [
        { role: "user", content: "Write the note. Her email is anna@example.com" },
        { role: "assistant", content: "Hi Anna, …" },
        { role: "user", content: "Shorter, please." },
      ],
    });
    expect(messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    const system = messages[0]!.content;
    expect(system.startsWith("You write lesson notes.")).toBe(true);
    expect(system).toContain("## Client Anna Malá\n- dog: Rex\n- phone: [phone]\nLast lesson: recall, 8 of 10.");
    expect(system).not.toContain("none");
    expect(system).toContain("[1] Recall — Steps\nReward every return.");
    expect(system.endsWith("Write in English.")).toBe(true);
    expect(messages[1]!.content).toBe("Write the note. Her email is [email]");

    const seen: string[] = [];
    const ai = createAssistant({ providers: [fakeProvider((r) => (seen.push(r.messages.at(-1)!.content), "Short note."))] });
    expect((await ai.chat({ id: "chat", system: "Help." }, { language: "en", messages: [{ role: "user", content: "Hi" }] })).text).toBe("Short note.");
    expect(seen).toEqual(["Hi"]);
  });
});

describe("assistant", () => {
  it("drafts with the local provider, cuts long output and reports usage without text", async () => {
    const events: UsageEvent[] = [];
    const ai = createAssistant({
      providers: [fakeProvider(() => "Rex did very well today, keep practising the weave poles.")],
      onUsage: (e) => events.push(e),
    });
    const draft = await ai.draft(note, { language: "en", facts: { dog: "Rex" } }, { context: { org: 1, user: 7 } });
    expect(draft).toMatchObject({ text: "Rex did very well today, keep practising", draft: true, kind: "local" });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ task: "lesson-note", ok: true, outputChars: 40, context: { org: 1, user: 7 } });
    expect(JSON.stringify(events)).not.toContain("Rex");
  });

  it("never uses a cloud provider without consent", async () => {
    const cloud = fakeProvider(() => "from the cloud", { kind: "cloud" });
    const ai = createAssistant({ providers: [cloud] });
    await expect(ai.draft(note, { language: "en" })).rejects.toBeInstanceOf(AiUnavailableError);
    expect(ai.providerFor()).toBeNull();
    expect((await ai.draft(note, { language: "en" }, { allowCloud: true })).text).toBe("from the cloud");
    const both = createAssistant({ providers: [cloud, fakeProvider(() => "local")] });
    expect((await both.draft(note, { language: "en" })).text).toBe("local");
  });

  it("times out", async () => {
    const events: UsageEvent[] = [];
    const ai = createAssistant({ providers: [fakeProvider(() => "late", { delayMs: 200 })], timeoutMs: 20, onUsage: (e) => events.push(e) });
    await expect(ai.draft(note, { language: "en" })).rejects.toBeInstanceOf(AiTimeoutError);
    expect(events[0]).toMatchObject({ ok: false, error: "AiTimeoutError" });
  });

  it("streams and returns structured output with one retry", async () => {
    const ai = createAssistant({ providers: [fakeProvider(() => "one two three")] });
    const chunks: string[] = [];
    for await (const c of ai.stream({ ...note, maxChars: 7 }, { language: "en" })) chunks.push(c);
    expect(chunks.join("")).toBe("one two");
    // A conversation turn streams the same way, with the whole conversation sent.
    const seen: string[] = [];
    const chat = createAssistant({ providers: [fakeProvider((r) => (seen.push(r.messages.map((m) => m.role).join(",")), "sure thing"))] });
    const parts: string[] = [];
    for await (const c of chat.streamChat(note, {
      language: "en",
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
        { role: "user", content: "shorter" },
      ],
    }))
      parts.push(c);
    expect(parts).toEqual(["sure ", "thing"]);
    expect(seen[0]).toMatch(/user,assistant,user$/);

    let calls = 0;
    const flaky = createAssistant({ providers: [fakeProvider(() => (++calls === 1 ? "not json" : '{"topics":["recall"]}'))] });
    const parse = (v: unknown) => {
      const topics = (v as { topics?: unknown }).topics;
      if (!Array.isArray(topics)) throw new Error("bad");
      return topics as string[];
    };
    expect(await flaky.structured(note, { language: "en" }, { jsonSchema: { type: "object" }, parse })).toEqual(["recall"]);
    expect(calls).toBe(2);
  });
});

describe("providers", () => {
  const fakeFetch = (handler: (url: string, body: Record<string, unknown>) => unknown, stream?: string[]) =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (body.stream && stream) return new Response(new Blob(stream.map((s) => `${s}\n`)).stream());
      return Response.json(handler(String(url), body));
    }) as typeof fetch;

  it("speaks Ollama's chat API", async () => {
    let seen: Record<string, unknown> = {};
    const p = ollamaProvider({
      baseUrl: "http://ollama",
      model: "gemma",
      fetch: fakeFetch(
        (_u, b) => ((seen = b), { message: { content: "hi" }, eval_count: 2 }),
        ['{"message":{"content":"a"}}', '{"message":{"content":"b"},"done":true}'],
      ),
    });
    expect(await p.generate({ messages: [{ role: "user", content: "x" }] })).toMatchObject({ text: "hi", completionTokens: 2 });
    expect(seen).toMatchObject({ model: "gemma", stream: false });
    expect(seen).not.toHaveProperty("think");
    const quiet = ollamaProvider({
      baseUrl: "http://ollama",
      model: "qwen3.5:4b",
      think: false,
      fetch: fakeFetch((_u, b) => ((seen = b), { message: { content: "ok" } }), []),
    });
    await quiet.generate({ messages: [] });
    expect(seen).toMatchObject({ model: "qwen3.5:4b", think: false });
    const out: string[] = [];
    for await (const c of p.stream!({ messages: [] })) out.push(c);
    expect(out).toEqual(["a", "b"]);
  });

  it("speaks the OpenAI chat completions API", async () => {
    const p = openAiCompatibleProvider({
      baseUrl: "http://llm",
      model: "m",
      kind: "cloud",
      apiKey: "k",
      fetch: fakeFetch(() => ({ choices: [{ message: { content: "ok" } }] }), ['data: {"choices":[{"delta":{"content":"x"}}]}', "data: [DONE]"]),
    });
    expect((await p.generate({ messages: [] })).text).toBe("ok");
    const out: string[] = [];
    for await (const c of p.stream!({ messages: [] })) out.push(c);
    expect(out).toEqual(["x"]);
  });
});

describe("embedders", () => {
  it("asks Ollama and OpenAI-compatible servers for vectors, in order", async () => {
    const seen: [string, Record<string, unknown>][] = [];
    const fetcher = (answer: unknown) =>
      (async (url: string | URL | Request, init?: RequestInit) => {
        seen.push([String(url), JSON.parse(String(init?.body)) as Record<string, unknown>]);
        return Response.json(answer);
      }) as typeof fetch;
    const ollama = ollamaEmbedder({
      baseUrl: "http://ollama",
      model: "bge-m3",
      fetch: fetcher({
        embeddings: [
          [1, 0],
          [0, 1],
        ],
      }),
    });
    expect(await ollama.embed(["a", "b"])).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(seen[0]).toEqual(["http://ollama/api/embed", { model: "bge-m3", input: ["a", "b"] }]);
    expect(ollama).toMatchObject({ kind: "local", model: "bge-m3" });

    const openai = openAiCompatibleEmbedder({
      baseUrl: "http://llama",
      model: "e5",
      kind: "local",
      fetch: fetcher({
        data: [
          { index: 1, embedding: [0, 1] },
          { index: 0, embedding: [1, 0] },
        ],
      }),
    });
    expect(await openai.embed(["a", "b"])).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(seen[1]).toEqual(["http://llama/v1/embeddings", { model: "e5", input: ["a", "b"] }]);
    expect(await openai.embed([])).toEqual([]);
    await expect(ollamaEmbedder({ baseUrl: "x", model: "m", fetch: fetcher({ embeddings: [[1]] }) }).embed(["a", "b"])).rejects.toThrow(/wrong number/);
  });

  it("fakes vectors from words, with synonyms standing in for meaning", async () => {
    const e = fakeEmbedder({ synonyms: [["recall", "přivolání"]] });
    const [a, b, c] = await e.embed(["Recall training", "Přivolání a trénink", "Price list"]);
    const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i]!, 0);
    expect(dot(a!, b!)).toBeGreaterThan(0.4);
    expect(dot(a!, c!)).toBeLessThan(0.1);
    expect(a!.length).toBe(256);
  });
});

describe("limitProvider", () => {
  it("takes one request at a time, in order; refuses beyond the queue; lets a waiting one leave", async () => {
    const log: string[] = [];
    let running = 0;
    const slow = fakeProvider(async (r) => {
      running++;
      expect(running).toBe(1);
      const name = r.messages[0]!.content;
      log.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      log.push(`end ${name}`);
      running--;
      return name;
    });
    const p = limitProvider(slow, { maxQueue: 2 });
    const ask = (name: string, signal?: AbortSignal) => p.generate({ messages: [{ role: "user", content: name }], ...(signal ? { signal } : {}) });
    const a = ask("a");
    const left = new AbortController();
    const b = ask("b", left.signal);
    const c = ask("c");
    expect(p.waiting).toBe(2);
    await expect(ask("d")).rejects.toThrow(/busy/);
    left.abort(new Error("page closed"));
    await expect(b).rejects.toThrow(/page closed/);
    expect((await Promise.all([a, c])).map((x) => x.text)).toEqual(["a", "c"]);
    expect(log).toEqual(["start a", "end a", "start c", "end c"]);
    expect([p.active, p.waiting]).toEqual([0, 0]);
  });

  it("holds the turn for a stream until it's read", async () => {
    const p = limitProvider(fakeProvider((r) => r.messages[0]!.content));
    const first = p.stream!({ messages: [{ role: "user", content: "one" }] })[Symbol.asyncIterator]();
    await first.next();
    expect(p.active).toBe(1);
    const second = p.generate({ messages: [{ role: "user", content: "two" }] });
    expect(p.waiting).toBe(1);
    while (!(await first.next()).done);
    expect((await second).text).toBe("two");
  });
});

describe("speech to text", () => {
  it("sends an utterance as a WAV to the transcription endpoint, with the language", async () => {
    let sent: { url: string; form: FormData } | undefined;
    const t = openAiCompatibleTranscriber({
      baseUrl: "http://127.0.0.1:9931/",
      model: "omni",
      kind: "local",
      fetch: (async (url: string, init: { body: FormData }) => (
        (sent = { url, form: init.body }),
        new Response(JSON.stringify({ text: " Rex přišel. " }))
      )) as never,
    });
    const pcm = new Uint8Array(3200);
    expect(await t.transcribe({ pcm16: pcm, sampleRate: 16000 }, { language: "cs" })).toBe("Rex přišel.");
    expect(sent!.url).toBe("http://127.0.0.1:9931/v1/audio/transcriptions");
    expect(sent!.form.get("model")).toBe("omni");
    expect(sent!.form.get("language")).toBe("cs");
    const wav = new Uint8Array(await (sent!.form.get("file") as Blob).arrayBuffer());
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe("RIFF");
    expect(wav.length).toBe(44 + 3200);
    expect(new DataView(wav.buffer).getUint32(24, true)).toBe(16000);
    expect(wavOf(new Uint8Array(2), 8000).length).toBe(46);
  });
});

describe("model choice (auto + withModel)", () => {
  it("omits the model field when none is configured (server auto-picks) and reports 'auto'", async () => {
    let sentBody = "";
    const p = openAiCompatibleProvider({
      baseUrl: "https://ai.example.test",
      kind: "local",
      fetch: (async (_url: string, init: { body: string }) => (
        (sentBody = init.body),
        new Response(JSON.stringify({ model: "ollama/qwen3.5:9b", choices: [{ message: { content: "hi" } }] }))
      )) as never,
    });
    expect(p.model).toBe("auto");
    const r = await p.generate({ messages: [{ role: "user", content: "hi" }] });
    expect(JSON.parse(sentBody).model).toBeUndefined();
    expect(r.model).toBe("ollama/qwen3.5:9b"); // the server's actual pick wins for reporting
  });

  it("withModel retargets, and the assistant applies a per-call model choice", async () => {
    const seen: string[] = [];
    const p = openAiCompatibleProvider({
      baseUrl: "https://ai.example.test",
      kind: "local",
      fetch: (async (_url: string, init: { body: string }) => (
        seen.push(JSON.parse(init.body).model),
        new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }))
      )) as never,
    });
    const assistant = createAssistant({ providers: [p] });
    expect(assistant.providerFor({ model: "colibri/qwen3.6-colibri" })?.model).toBe("colibri/qwen3.6-colibri");
    const d = await assistant.draft(note, { language: "en", instruction: "x" });
    expect(seen[0]).toBeUndefined();
    const d2 = await assistant.draft(note, { language: "en", instruction: "x" }, { model: "colibri/qwen3.6-colibri" });
    expect(seen[1]).toBe("colibri/qwen3.6-colibri");
    expect(d2.model).toBe("colibri/qwen3.6-colibri");
    expect(d.text).toBe("ok");
  });

  it("ollama withModel strips the router provider prefix", () => {
    const p = ollamaProvider({ baseUrl: "http://127.0.0.1:11434", model: "qwen3.5:4b" });
    expect(p.withModel?.("ollama/qwen3.5:9b")?.model).toBe("qwen3.5:9b");
    expect(p.withModel?.("llama3.2:latest")?.model).toBe("llama3.2:latest");
  });

  it("transcriber without a model omits the field (server auto-picks) and withModel sets it", async () => {
    const forms: FormData[] = [];
    const t = openAiCompatibleTranscriber({
      baseUrl: "https://ai.example.test",
      kind: "local",
      fetch: (async (_url: string, init: { body: FormData }) => (forms.push(init.body), new Response(JSON.stringify({ text: "ahoj" })))) as never,
    });
    expect(t.model).toBe("auto");
    await t.transcribe({ pcm16: new Uint8Array(64), sampleRate: 16000 });
    expect(forms[0]!.get("model")).toBeNull();
    await t.withModel?.("whispercpp/ggml-large-v3-turbo-q5_0").transcribe({ pcm16: new Uint8Array(64), sampleRate: 16000 });
    expect(forms[1]!.get("model")).toBe("whispercpp/ggml-large-v3-turbo-q5_0");
  });
});
