import { describe, expect, it } from "vitest";
import {
  AiTimeoutError,
  AiUnavailableError,
  buildChatMessages,
  buildMessages,
  createAssistant,
  fakeProvider,
  ollamaProvider,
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
