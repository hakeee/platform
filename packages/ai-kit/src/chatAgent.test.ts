import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { AgentEvent } from "./agent.ts";
import type { ChatClient, ChatOptions, ChatResult } from "./chat.ts";
import { createChatAgent } from "./chatAgent.ts";
import { defineTool } from "./tools.ts";

type Reply = string | { reasoning?: string; text?: string; calls?: { name: string; arguments: string }[] };

/** A chat client that answers from a script and records each request. */
function scriptedChat(replies: Reply[]) {
  const requests: ChatOptions[] = [];
  let n = 0;
  const chat: ChatClient = {
    async complete(options) {
      requests.push({ ...options, messages: structuredClone(options.messages) });
      const next = replies[n++] ?? "";
      const reply = typeof next === "string" ? { text: next } : next;
      if (reply.reasoning) options.onDelta?.({ reasoning: reply.reasoning });
      if (reply.text) options.onDelta?.({ text: reply.text });
      return {
        text: reply.text ?? "",
        reasoning: reply.reasoning ?? "",
        toolCalls: (reply.calls ?? []).map((call, i) => ({ id: `c${n}-${i}`, ...call })),
        usage: { inputTokens: 0, outputTokens: 0 },
        ms: 1,
      } satisfies ChatResult;
    },
  };
  return { chat, requests };
}

const weather = defineTool({
  name: "get_weather",
  description: "Weather",
  parameters: z.object({ city: z.string() }),
  run: ({ city }) => ({ city, forecast: "rain" }),
});
const reminder = defineTool({
  name: "set_reminder",
  description: "Reminder",
  parameters: z.object({ time: z.string() }),
  confirm: true,
  run: ({ time }) => ({ ok: true, time }),
});

describe("createChatAgent()", () => {
  it("runs tool calls, sends results back and keeps the conversation for the next turn", async () => {
    const { chat, requests } = scriptedChat([{ calls: [{ name: "get_weather", arguments: '{"city":"Göteborg"}' }] }, "Regn.", "Varsågod."]);
    const events: AgentEvent[] = [];
    const agent = createChatAgent({ chat, instructions: "Var kort.", tools: [weather], onEvent: (e) => events.push(e) });

    const result = await agent.sendText("Vädret?", { note: "(notis)" });
    expect(result).toMatchObject({ text: "Regn.", steps: 2, stopped: "done" });
    expect(result.toolCalls[0]?.outcome).toEqual({ status: "ok", result: { city: "Göteborg", forecast: "rain" } });
    expect(requests[0]?.messages).toEqual([
      { role: "system", content: "Var kort." },
      { role: "user", content: "Vädret?\n\n(notis)" },
    ]);
    expect(requests[0]?.tools).toEqual([weather]);
    expect(requests[1]?.messages.slice(2)).toEqual([
      { role: "assistant", content: null, tool_calls: [{ id: "c1-0", type: "function", function: { name: "get_weather", arguments: '{"city":"Göteborg"}' } }] },
      { role: "tool", tool_call_id: "c1-0", content: '{"city":"Göteborg","forecast":"rain"}' },
    ]);

    await agent.sendText("Tack");
    expect(requests[2]?.messages).toHaveLength(6);
    expect(agent.messages.at(-1)).toEqual({ role: "assistant", content: "Varsågod." });
    expect(events.map((e) => e.type)).toEqual([
      "turn.started",
      "tool.called",
      "tool.running",
      "tool.finished",
      "text.delta",
      "turn.finished",
      "turn.started",
      "text.delta",
      "turn.finished",
    ]);
  });

  it("streams reasoning separately and passes per-turn extra fields", async () => {
    const { chat, requests } = scriptedChat([{ reasoning: "13:20 + 2h35", text: "15:55" }]);
    const events: AgentEvent[] = [];
    const agent = createChatAgent({ chat, extra: { top_k: 20 }, onEvent: (e) => events.push(e) });
    await agent.sendText("När?", { input: "voice", extra: { reasoning_effort: "medium" } });
    expect(requests[0]?.extra).toEqual({ top_k: 20, reasoning_effort: "medium" });
    expect(requests[0]?.messages[0]).toEqual({ role: "user", content: "När?" });
    expect(events[0]).toMatchObject({ type: "turn.started", input: "voice" });
    expect(events.find((e) => e.type === "reasoning.delta")).toMatchObject({ delta: "13:20 + 2h35", step: 1 });
  });

  it("a declined change comes back as the user's message after the tool results", async () => {
    const { chat, requests } = scriptedChat([{ calls: [{ name: "set_reminder", arguments: '{"time":"07:30"}' }] }, "Ändrat till 07:00?"]);
    const agent = createChatAgent({
      chat,
      tools: [reminder],
      confirm: () => ({ approved: false, reason: "wants a change", userMessage: "nej, sju istället" }),
    });
    await agent.sendText("Påminn mig halv åtta");
    expect(requests[1]?.messages.slice(-2)).toEqual([
      { role: "tool", tool_call_id: "c1-0", content: expect.stringContaining("wants a change") },
      { role: "user", content: "nej, sju istället" },
    ]);
  });

  it("cancel() during a confirmation ends the turn and keeps the history valid", async () => {
    const { chat, requests } = scriptedChat([{ calls: [{ name: "set_reminder", arguments: '{"time":"07:30"}' }] }, "ok"]);
    let agent!: ReturnType<typeof createChatAgent>;
    agent = createChatAgent({
      chat,
      tools: [reminder],
      confirm: ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve(false));
          queueMicrotask(() => agent.cancel());
        }),
    });
    const result = await agent.sendText("Påminn mig");
    expect(result.stopped).toBe("cancelled");
    expect(requests).toHaveLength(1);
    // The call got a (declined) result, so the exchange is complete and kept.
    expect(agent.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
  });

  it("an aborted request keeps the user's message and drops nothing else; errors reject", async () => {
    const chat: ChatClient = {
      complete: ({ signal }) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
    };
    const agent = createChatAgent({ chat });
    const turn = agent.sendText("Hej");
    await Promise.resolve();
    agent.cancel();
    expect((await turn).stopped).toBe("cancelled");
    expect(agent.messages).toEqual([{ role: "user", content: "Hej" }]);

    const failing = createChatAgent({ chat: { complete: () => Promise.reject(new Error("500")) } });
    await expect(failing.sendText("Hej")).rejects.toThrow("500");
    expect(failing.messages).toEqual([]);
  });

  it("configure() changes instructions and tools mid-conversation", async () => {
    const { chat, requests } = scriptedChat(["a", "b"]);
    const agent = createChatAgent({ chat, instructions: "sv" });
    await agent.sendText("1");
    agent.configure({ instructions: "en", tools: [weather] });
    await agent.sendText("2");
    expect(requests[1]?.messages[0]).toEqual({ role: "system", content: "en" });
    expect(requests[1]?.tools).toEqual([weather]);
  });
});
