import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createVoiceAgent, type AgentEvent } from "./agent.ts";
import { createChatClient, userMessage } from "./chat.ts";
import { createDecisionClient } from "./decision.ts";
import { judgeConfirmation } from "./specialists.ts";
import { defineTool, executeToolCall } from "./tools.ts";

/** A scripted stand-in for the llama.cpp realtime socket. `onSend` lets a test play the server. */
class FakeSocket extends EventTarget {
  static last: FakeSocket;
  sent: Record<string, unknown>[] = [];
  closed = false;
  onSend: (event: Record<string, unknown>) => void = () => {};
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
    this.onSend(event);
  }
  close() {
    this.closed = true;
  }
  emit(event: Record<string, unknown>) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
  }
  /** Answers the next response.create calls in order: a string is a text answer, an array is tool calls. */
  script(responses: (string | { name: string; arguments: string }[])[]) {
    let n = 0;
    this.onSend = (event) => {
      if (event.type !== "response.create") return;
      const next = responses[n++];
      queueMicrotask(() => {
        if (typeof next === "string") {
          this.emit({ type: "response.output_text.delta", delta: next });
          this.emit({
            type: "response.done",
            response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: next }] }] },
          });
        } else {
          const output = (next ?? []).map((call, i) => ({ type: "function_call", call_id: `c${n}-${i}`, ...call }));
          this.emit({ type: "response.done", response: { status: "completed", output } });
        }
      });
    };
  }
  ofType(type: string) {
    return this.sent.filter((event) => event.type === type);
  }
}

const originalWebSocket = globalThis.WebSocket;
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.WebSocket = originalWebSocket;
  globalThis.fetch = originalFetch;
});

const weather = defineTool({
  name: "get_weather",
  description: "Weather for a city",
  parameters: z.object({ city: z.string() }),
  run: ({ city }) => ({ city, forecast: "rain" }),
});
const reminder = defineTool({
  name: "set_reminder",
  description: "Create a reminder",
  parameters: z.object({ time: z.string().regex(/^\d\d:\d\d$/), text: z.string() }),
  confirm: true,
  run: (args) => ({ ok: true, ...args }),
});

async function openAgent(options: Partial<Parameters<typeof createVoiceAgent>[0]> = {}) {
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  const events: AgentEvent[] = [];
  const agent = await createVoiceAgent({
    baseUrl: "http://127.0.0.1:9931",
    model: "omni",
    instructions: "Be brief.",
    tools: [weather, reminder],
    onEvent: (event) => events.push(event),
    ...options,
  });
  return { agent, socket: FakeSocket.last, events };
}

describe("createVoiceAgent()", () => {
  it("configures the session with instructions and tool schemas, text output only", async () => {
    const { socket } = await openAgent({ sampleRate: 48000 });
    expect(socket.url).toBe("ws://127.0.0.1:9931/v1/realtime?model=omni");
    const update = socket.ofType("session.update")[0] as { session: Record<string, unknown> };
    expect(update.session).toMatchObject({
      type: "realtime",
      instructions: "Be brief.",
      output_modalities: ["text"],
      audio: { input: { format: { type: "audio/pcm", rate: 48000 } } },
    });
    expect((update.session.tools as unknown[])[0]).toEqual({
      type: "function",
      name: "get_weather",
      description: "Weather for a city",
      parameters: {
        type: "object",
        properties: { city: { type: "string" } },
        required: ["city"],
        additionalProperties: false,
      },
    });
  });

  it("runs tool calls, sends their output back and resolves with the final answer", async () => {
    const { agent, socket, events } = await openAgent();
    socket.script([[{ name: "get_weather", arguments: '{"city":"Göteborg"}' }], "Regn i Göteborg."]);

    const result = await agent.sendText("Väder i Göteborg?");

    expect(result).toMatchObject({ text: "Regn i Göteborg.", steps: 2, stopped: "done" });
    expect(result.toolCalls[0]!.outcome).toEqual({ status: "ok", result: { city: "Göteborg", forecast: "rain" } });
    expect(socket.ofType("conversation.item.create")).toEqual([
      { type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: "Väder i Göteborg?" }] } },
      { type: "conversation.item.create", item: { type: "function_call_output", call_id: "c1-0", output: '{"city":"Göteborg","forecast":"rain"}' } },
    ]);
    expect(events.map((e) => e.type)).toEqual(["turn.started", "tool.called", "tool.running", "tool.finished", "text.delta", "turn.finished"]);
  });

  it("a note is sent as a second text part of the user's message", async () => {
    const { agent, socket } = await openAgent();
    socket.script(["15:55."]);
    await agent.sendText("När slutar mötet?", { note: "(A reasoning model says: 15:55)" });
    expect(socket.ofType("conversation.item.create")[0]).toEqual({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "När slutar mötet?" },
          { type: "input_text", text: "(A reasoning model says: 15:55)" },
        ],
      },
    });
  });

  it("returns invalid arguments to the model as an error instead of running the tool", async () => {
    const run = vi.fn();
    const strict = defineTool({ name: "get_weather", description: "", parameters: z.object({ city: z.string() }), run });
    const { agent, socket } = await openAgent({ tools: [strict] });
    socket.script([[{ name: "get_weather", arguments: '{"town":"Lund"}' }], "Vilken stad?"]);

    const result = await agent.sendText("Väder?");

    expect(run).not.toHaveBeenCalled();
    expect(result.toolCalls[0]!.outcome.status).toBe("invalid_arguments");
    const output = socket.ofType("conversation.item.create")[1] as { item: { output: string } };
    expect(JSON.parse(output.item.output).error).toMatch(/city/);
  });

  it("asks before confirm: true tools, and a declined change comes back as the user's own message", async () => {
    const confirm = vi.fn(async () => ({ approved: false as const, reason: "Not done: the user wants a change.", userMessage: "klockan sju istället" }));
    const { agent, socket, events } = await openAgent({ confirm });
    socket.script([[{ name: "set_reminder", arguments: '{"time":"07:30","text":"Ring mamma"}' }], "Okej, vilken tid?"]);

    const result = await agent.sendText("Påminn mig halv åtta");

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ args: { time: "07:30", text: "Ring mamma" } }));
    expect(events.some((e) => e.type === "tool.confirming")).toBe(true);
    expect(result.toolCalls[0]!.outcome).toEqual({ status: "declined", error: "Not done: the user wants a change.", userMessage: "klockan sju istället" });
    expect(socket.ofType("conversation.item.create").at(-1)).toEqual({
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text: "klockan sju istället" }] },
    });
  });

  it("declines confirm: true tools when there is no confirm hook", async () => {
    const { agent, socket } = await openAgent();
    socket.script([[{ name: "set_reminder", arguments: '{"time":"07:30","text":"x"}' }], "Ok."]);
    const result = await agent.sendText("Påminn mig");
    expect(result.toolCalls[0]!.outcome.status).toBe("declined");
  });

  it("stops after maxSteps rounds of tool calls", async () => {
    const { agent, socket } = await openAgent({ maxSteps: 2 });
    const call = [{ name: "get_weather", arguments: '{"city":"A"}' }];
    socket.script([call, call, call]);
    const result = await agent.sendText("Loop");
    expect(result).toMatchObject({ steps: 2, stopped: "max_steps" });
    expect(socket.ofType("response.create")).toHaveLength(2);
  });

  it("a voice turn commits the appended audio and asks for a response", async () => {
    const { agent, socket } = await openAgent();
    socket.script(["Hej!"]);
    agent.appendAudio(new Int16Array(0)); // dropped
    agent.appendAudio(new Int16Array([1, -1]));
    const result = await agent.endVoiceTurn();
    expect(result.text).toBe("Hej!");
    expect(socket.sent.slice(1).map((e) => e.type)).toEqual(["input_audio_buffer.append", "input_audio_buffer.commit", "response.create"]);
  });

  it("a voice turn can carry a text note after the audio", async () => {
    const { agent, socket } = await openAgent();
    socket.script(["Ok."]);
    await agent.endVoiceTurn({ note: "(An image is attached.)" });
    expect(socket.sent.slice(1).map((e) => e.type)).toEqual(["input_audio_buffer.commit", "conversation.item.create", "response.create"]);
  });

  it("cancel() aborts a pending confirmation and sends no further response.create", async () => {
    let seenSignal: AbortSignal | undefined;
    const { agent, socket } = await openAgent({
      confirm: ({ signal }) =>
        new Promise((resolve) => {
          seenSignal = signal;
          signal.addEventListener("abort", () => resolve(false));
        }),
    });
    socket.script([[{ name: "set_reminder", arguments: '{"time":"07:30","text":"x"}' }], "never"]);
    const turn = agent.sendText("Påminn mig");
    await vi.waitFor(() => expect(seenSignal).toBeDefined());
    agent.cancel();
    await expect(turn).resolves.toMatchObject({ stopped: "cancelled" });
    expect(socket.ofType("response.create")).toHaveLength(1);
  });

  it("configure() changes the audio rate any time, but instructions and tools only before the first message", async () => {
    const { agent, socket } = await openAgent();
    await agent.configure({ tools: [weather] });
    socket.script(["Hej."]);
    await agent.sendText("Hej");

    await agent.configure({ sampleRate: 48000 });
    expect(socket.ofType("session.update").at(-1)).toEqual({
      type: "session.update",
      session: { type: "realtime", audio: { input: { format: { type: "audio/pcm", rate: 48000 } } } },
    });
    await expect(agent.configure({ instructions: "Other" })).rejects.toThrow("can't change once the conversation has started");
  });

  it("server errors reject the turn; close() rejects queued turns", async () => {
    const { agent, socket } = await openAgent();
    socket.onSend = (event) => {
      if (event.type === "response.create") queueMicrotask(() => socket.emit({ type: "error", error: { message: "context full" } }));
    };
    await expect(agent.sendText("x")).rejects.toThrow("context full");
    agent.close();
    await expect(agent.sendText("y")).rejects.toThrow("closed");
  });
});

describe("executeToolCall()", () => {
  it("reports unknown tools, bad JSON and thrown errors as outcomes", async () => {
    const failing = defineTool({
      name: "boom",
      description: "",
      parameters: z.object({}),
      run: () => {
        throw new Error("kaboom");
      },
    });
    const signal = new AbortController().signal;
    expect((await executeToolCall([failing], { id: "1", name: "nope", arguments: "{}" }, { signal })).status).toBe("unknown_tool");
    expect((await executeToolCall([failing], { id: "1", name: "boom", arguments: "{oops" }, { signal })).status).toBe("invalid_arguments");
    expect(await executeToolCall([failing], { id: "1", name: "boom", arguments: "" }, { signal })).toEqual({ status: "failed", error: "kaboom" });
  });
});

describe("createChatClient()", () => {
  it("sends images and tools, and parses a streamed answer, reasoning and tool calls", async () => {
    const chunks = [
      { choices: [{ delta: { reasoning_content: "Adding up" } }] },
      { choices: [{ delta: { content: "182" } }] },
      { choices: [{ delta: { content: ",83" } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "t1", function: { name: "get_weather", arguments: '{"ci' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ty":"Lund"}' } }] } }] },
      { choices: [], usage: { prompt_tokens: 300, completion_tokens: 40 } },
    ];
    const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(body, { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const deltas: unknown[] = [];
    const chat = createChatClient({ baseUrl: "http://x/", model: "vision" });
    const result = await chat.complete({ messages: [userMessage("Total?", ["data:image/png;base64,AA"])], tools: [weather], onDelta: (d) => deltas.push(d) });

    expect(result).toMatchObject({
      text: "182,83",
      reasoning: "Adding up",
      toolCalls: [{ id: "t1", name: "get_weather", arguments: '{"city":"Lund"}' }],
      usage: { inputTokens: 300, outputTokens: 40 },
    });
    expect(deltas[0]).toEqual({ reasoning: "Adding up" });
    const request = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    expect(fetchMock.mock.calls[0]![0]).toBe("http://x/v1/chat/completions");
    expect(request.model).toBe("vision");
    expect(request.messages[0].content[0]).toEqual({ type: "image_url", image_url: { url: "data:image/png;base64,AA" } });
    expect(request.tools[0].function.name).toBe("get_weather");
  });
});

describe("createDecisionClient()", () => {
  it("posts questions to /v1/systemone and returns typed answers", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({
        answers: { answer: { type: "choice", choice: "change", probabilities: { approve: 0.02, decline: 0.02, change: 0.96 }, confidence: 0.96 } },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const decider = createDecisionClient({ baseUrl: "http://x", model: "decider" });

    const verdict = await judgeConfirmation(decider, "May I set a reminder at 07:30?", "nej, klockan sju istället");

    expect(verdict.choice).toBe("change");
    expect(verdict.confidence).toBe(0.96);
    const request = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    expect(fetchMock.mock.calls[0]![0]).toBe("http://x/v1/systemone");
    expect(request.model).toBe("decider");
    expect(request.state).toContain("nej, klockan sju istället");
    expect(Object.keys(request.questions.answer.criteria)).toEqual(["approve", "decline", "change"]);
  });

  it("throws when an answer is missing", async () => {
    globalThis.fetch = vi.fn(async () => Response.json({ answers: {} })) as unknown as typeof fetch;
    const decider = createDecisionClient({ baseUrl: "http://x" });
    await expect(decider.probability("s", "q?")).rejects.toThrow('no answer for "answer"');
  });
});
