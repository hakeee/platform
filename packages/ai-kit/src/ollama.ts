import { toJSONSchema, type z } from "zod";

export interface OllamaClientConfig {
  baseUrl: string;
}

export interface GenerateOptions {
  model: string;
  prompt: string;
  temperature?: number;
}

export class InvalidStructuredOutputError extends Error {
  constructor(
    public readonly raw: string,
    public readonly cause: unknown,
  ) {
    super("Ollama returned output that didn't match the expected schema");
  }
}

/**
 * A thin fetch wrapper around Ollama's HTTP API. Nothing here ever
 * touches disk - every call is a request/response round trip held in
 * memory, by design (see diskGuard.test.ts). Takes its base URL
 * explicitly rather than reading an env var itself, so it stays a
 * library rather than reaching into process.env on its own.
 */
export function createOllamaClient(config: OllamaClientConfig) {
  async function generate(options: GenerateOptions & { format?: Record<string, unknown> }): Promise<string> {
    const response = await fetch(`${config.baseUrl}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: options.model,
        prompt: options.prompt,
        format: options.format,
        stream: false,
        options: { temperature: options.temperature ?? 0.1 },
      }),
    });

    if (!response.ok) {
      throw new Error(`Ollama request failed: ${response.status}`);
    }

    const data = (await response.json()) as { response: string };
    return data.response;
  }

  /** A text embedding via Ollama's embedding model. */
  async function embed(model: string, prompt: string): Promise<number[]> {
    const response = await fetch(`${config.baseUrl}/api/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, prompt }),
    });

    if (!response.ok) {
      throw new Error(`Ollama embeddings request failed: ${response.status}`);
    }

    const data = (await response.json()) as { embedding: number[] };
    return data.embedding;
  }

  /**
   * Runs one prompt through Ollama with structured output (`format` = a
   * zod schema converted to JSON Schema), parses and validates the
   * result, and retries once on invalid output before giving up - the
   * caller sees `InvalidStructuredOutputError`, never a silently-accepted
   * malformed result.
   */
  async function generateStructured<T extends z.ZodType>(schema: T, options: GenerateOptions): Promise<z.infer<T>> {
    const format = toJSONSchema(schema);

    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = await generate({ ...options, format });
      try {
        return schema.parse(JSON.parse(raw));
      } catch (error) {
        if (attempt === 1) {
          throw new InvalidStructuredOutputError(raw, error);
        }
      }
    }

    // Unreachable - the loop above always returns or throws.
    throw new Error("unreachable");
  }

  return { generate, embed, generateStructured };
}

export type OllamaClient = ReturnType<typeof createOllamaClient>;
