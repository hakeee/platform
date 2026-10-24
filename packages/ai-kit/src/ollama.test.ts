import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createOllamaClient, InvalidStructuredOutputError } from "./ollama.js";

function mockFetch(responses: unknown[]) {
  let call = 0;
  return vi.fn(async (_url: string, _init?: RequestInit) => {
    const body = responses[call] ?? responses[responses.length - 1];
    call += 1;
    return new Response(JSON.stringify(body), { status: 200 });
  });
}

describe("createOllamaClient", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("generate() posts the prompt and returns the response text", async () => {
    const fetchMock = mockFetch([{ response: "hello" }]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = createOllamaClient({ baseUrl: "http://localhost:11434" });
    const result = await client.generate({ model: "llama3.1:8b", prompt: "hi" });

    expect(result).toBe("hello");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://localhost:11434/api/generate");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body).toMatchObject({ model: "llama3.1:8b", prompt: "hi", stream: false });
  });

  it("embed() posts to the embeddings endpoint and returns the vector", async () => {
    const fetchMock = mockFetch([{ embedding: [0.1, 0.2, 0.3] }]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = createOllamaClient({ baseUrl: "http://localhost:11434" });
    const result = await client.embed("nomic-embed-text", "some text");

    expect(result).toEqual([0.1, 0.2, 0.3]);
  });

  it("generateStructured() parses valid JSON matching the schema on the first try", async () => {
    const fetchMock = mockFetch([{ response: JSON.stringify({ mood: "happy" }) }]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const schema = z.object({ mood: z.string() });
    const client = createOllamaClient({ baseUrl: "http://localhost:11434" });
    const result = await client.generateStructured(schema, { model: "llama3.1:8b", prompt: "hi" });

    expect(result).toEqual({ mood: "happy" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("generateStructured() retries once on invalid output, then succeeds", async () => {
    const fetchMock = mockFetch([{ response: "not json" }, { response: JSON.stringify({ mood: "sad" }) }]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const schema = z.object({ mood: z.string() });
    const client = createOllamaClient({ baseUrl: "http://localhost:11434" });
    const result = await client.generateStructured(schema, { model: "llama3.1:8b", prompt: "hi" });

    expect(result).toEqual({ mood: "sad" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("generateStructured() throws InvalidStructuredOutputError after the retry also fails", async () => {
    const fetchMock = mockFetch([{ response: "not json" }, { response: "still not json" }]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const schema = z.object({ mood: z.string() });
    const client = createOllamaClient({ baseUrl: "http://localhost:11434" });

    await expect(client.generateStructured(schema, { model: "llama3.1:8b", prompt: "hi" })).rejects.toBeInstanceOf(
      InvalidStructuredOutputError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
